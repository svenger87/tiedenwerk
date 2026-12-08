import { createAdminClient } from "@/lib/db/server";
import { resolveOpenWeatherKey } from "@/lib/api-keys";
import { familyTimeZone } from "@/lib/family-time";
import { readFamilyWeather } from "@/lib/integration-weather";
import { SETTINGS_KEYS } from "@/lib/settings-keys";
import type { SignalHome, SignalVehicle, SignalWeather } from "./types";
import { getSnapshot } from "@/lib/ha/snapshot";
import { usedEntityBase, withSafety, type UsedEntityDeps } from "@/lib/ha/used-entities";
import type { HaIo, HaState } from "@/lib/home/ha-client";
import { isVehicleConfigured, normaliseVehicleConfig } from "@/plugins/vehicles/config";
import { pluggedInOf, readVehicle, type VehicleEntityConfig } from "@/plugins/vehicles/readings";

/**
 * The two signals that come from outside Tiedenwerk.
 *
 * Kept apart from signals.ts on purpose. Everything there reads the family's
 * own database and is therefore fast, always available, and impossible to
 * misconfigure. These two cross the network to a third party, can be absent
 * entirely, and can be *slow* — which on a five-minute evaluation loop is the
 * dangerous one.
 *
 * Both return undefined rather than throwing, and both are bounded by a
 * timeout: the weather call by EXTERNAL_TIMEOUT_MS below, Home Assistant by
 * the shared snapshot's request, which ha-client bounds with HA_TIMEOUT_MS
 * (10 s). Eight of the ten shipped rules use neither, so a household with no
 * weather key and no Home Assistant must lose nothing at all.
 */

/**
 * The weather call's bound. Short: the evaluation runs on a schedule and
 * nothing is waiting on the answer. Home Assistant is not bounded by this.
 */
const EXTERNAL_TIMEOUT_MS = 6000;

async function readSetting<T>(familyId: string, key: string): Promise<T | null> {
  try {
    const db = createAdminClient();
    const { data } = await db
      .from("settings")
      .select("value")
      .eq("family_id", familyId)
      .eq("key", key)
      .maybeSingle();
    return (data?.value ?? null) as T | null;
  } catch {
    return null;
  }
}

/**
 * Today's chance of rain, from the same provider requests (and cache) as the
 * weather widget and the assistant's weather (lib/integration-weather.ts), so
 * the board and the widget cannot disagree about the weather.
 *
 * Asked directly with the family's key (its own from Settings, else the
 * server's), not through /api/weather/forecast over HTTP: that route answers
 * only a signed-in screen, and this runs on the server's schedule with no
 * session at all. Temperatures stay Celsius whatever the family shows.
 */
export async function fetchWeather(familyId: string): Promise<SignalWeather | undefined> {
  try {
    const result = await readFamilyWeather({
      setting: (key) => (key === SETTINGS_KEYS.weatherUnits ? Promise.resolve(null) : readSetting(familyId, key)),
      timeZone: () => familyTimeZone(familyId),
      apiKey: () => resolveOpenWeatherKey(familyId),
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(EXTERNAL_TIMEOUT_MS) }),
      now: () => new Date(),
    });
    if (result.status !== 200) return undefined;
    const today = result.body.daily[0];
    if (!today) return undefined;

    return {
      temperatureMin: numberOrNull(today.temp_min),
      temperatureMax: numberOrNull(today.temp_max),
      precipitationChance: numberOrNull(today.rain_chance_pct),
      condition: typeof today.condition === "string" ? today.condition : null,
    };
  } catch {
    return undefined;
  }
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Home Assistant's current states, narrowed to what a rule can use.
 *
 * Read from the family's shared snapshot (lib/ha/snapshot.ts), the one the
 * screens and the assistant read too, so the attention run costs Home
 * Assistant no request of its own while a screen is polling. The address and
 * token come the way every other reader gets them (ha-client's
 * `haConnection`: the setting with its secret merged back in).
 *
 * A full /api/states on a real installation is hundreds of entities and a
 * megabyte of attributes; only the on/off ones are of any use to a rule about
 * doors and windows, and carrying the rest would be copied into every item's
 * evidence. Narrowed here rather than in the rule so what reaches the rules
 * stays small. Undefined, never a throw, when Home Assistant is not
 * connected, refused the token or did not answer.
 *
 * `io` exists for the specs; the attention run passes nothing.
 */
export async function fetchHome(
  familyId: string,
  io: HaIo & { used?: UsedEntityDeps } = {},
): Promise<SignalHome | undefined> {
  try {
    const snapshot = await getSnapshot(familyId, io);
    if (snapshot.tokenRejected) return undefined;

    const states: Record<string, string> = {};
    const deviceClasses: Record<string, string> = {};
    const lastChanged: Record<string, string> = {};
    const batteries: Record<string, number> = {};
    for (const entity of snapshot.states) {
      const id = entity.entity_id;
      if (!id.startsWith("binary_sensor.") && !id.startsWith("input_boolean.")) continue;
      states[id] = entity.state;
      const deviceClass = entity.attributes.device_class;
      if (typeof deviceClass === "string") deviceClasses[id] = deviceClass;
      if (typeof entity.last_changed === "string") lastChanged[id] = entity.last_changed;
    }

    // The two hints about the family's own devices read only the entities the
    // family uses (its screens, cars, energy, media players): a phone's
    // battery from the companion app is somebody's phone, not a device in
    // the house, and would be named every evening. Without the used set (the
    // database unreadable) there is no answer for either, and none is guessed.
    const unavailable: Record<string, string> = {};
    try {
      const base = await usedEntityBase(familyId, io.used);
      // The safety sensors count for "unavailable" whatever the banner switch
      // says: a dead smoke detector matters most when nobody would see it go off.
      const used = withSafety({ ...base, safety: true }, snapshot.states);
      for (const entity of snapshot.states) {
        const id = entity.entity_id;
        if (!used.has(id)) continue;
        if (entity.state === "unavailable") {
          if (typeof entity.last_changed === "string") unavailable[id] = entity.last_changed;
          continue;
        }
        // A battery level: the slow low-battery hint. A non-number is no reading.
        const level = batteryPercent(entity);
        if (level !== null) batteries[id] = level;
      }
    } catch {
      /* no used set: neither hint */
    }
    return { states, deviceClasses, lastChanged, batteries, unavailable };
  } catch {
    return undefined;
  }
}

/**
 * A battery sensor's level in percent, or null when it is not one. Home
 * Assistant expects the unit `%` for device_class battery; a sensor reporting
 * volts, or with no unit at all, is not a percentage and a "below 20" check
 * on it would name a healthy 3 V cell. Those are left out rather than guessed.
 */
export function batteryPercent(entity: Pick<HaState, "entity_id" | "state" | "attributes">): number | null {
  if (!entity.entity_id.startsWith("sensor.")) return null;
  if (entity.attributes.device_class !== "battery") return null;
  if (entity.attributes.unit_of_measurement !== "%") return null;
  if (entity.state.trim() === "") return null;
  const level = Number(entity.state);
  return Number.isFinite(level) ? level : null;
}

/** A `vehicles` row, as much of it as the plug-in reminder reads. */
export interface VehicleSignalRow {
  id: string;
  nickname: string;
  config: unknown;
}

export interface VehiclesIo extends HaIo {
  /** The family's cars; the attention run reads the table. */
  loadVehicleRows?: (familyId: string) => Promise<VehicleSignalRow[]>;
}

/** Large enough for any household; bounds the read. */
const MAX_VEHICLES = 100;

async function familyVehicleRows(familyId: string): Promise<VehicleSignalRow[]> {
  const { data, error } = await createAdminClient()
    .from("vehicles")
    .select("id, nickname, config")
    .eq("family_id", familyId)
    .limit(MAX_VEHICLES);
  if (error) throw new Error("the family's vehicles could not be read");
  return (data ?? []) as VehicleSignalRow[];
}

/**
 * The entities the reminder needs from a car's config, and nothing else: the
 * battery, the charging state and power, the plug. Picked by name rather than
 * by leaving keys out, so the car's tracker and its presence-like `state`
 * entity are never looked up, whatever the config names.
 */
const REMINDER_KEYS = [
  "battery_level", "charging_state", "plugged_in", "charging_rate", "charger_power",
] as const satisfies readonly (keyof VehicleEntityConfig)[];

/**
 * The family's cars with their charge and plug, from the shared snapshot
 * (the same one `fetchHome` and the screens read), resolved by the cards'
 * own `readVehicle` and `pluggedInOf`, so the reminder and the card cannot
 * disagree about "unplugged".
 *
 * A car without a battery entity is left out. Undefined, never a throw, when
 * the cars cannot be read, or Home Assistant is not connected, refused the
 * token or did not answer. No cars: an empty list, without asking Home
 * Assistant.
 */
export async function fetchVehicles(familyId: string, io: VehiclesIo = {}): Promise<SignalVehicle[] | undefined> {
  try {
    const rows = await (io.loadVehicleRows ?? familyVehicleRows)(familyId);
    const cars = rows
      .map((row) => ({ row, config: normaliseVehicleConfig(row.config) }))
      .filter(({ config }) => isVehicleConfigured(config));
    if (cars.length === 0) return [];

    const snapshot = await getSnapshot(familyId, io);
    if (snapshot.tokenRejected) return undefined;
    const byId = new Map<string, HaState>(snapshot.states.map((entity) => [entity.entity_id, entity]));

    return cars.map(({ row, config }) => {
      const picked: VehicleEntityConfig = {};
      for (const key of REMINDER_KEYS) picked[key] = config[key];
      const readings = readVehicle(picked, byId);
      const battery = readings.battery?.value;
      return {
        id: String(row.id),
        nickname: String(row.nickname ?? ""),
        batteryPct: typeof battery === "number" && Number.isFinite(battery) ? Math.round(battery) : null,
        pluggedIn: pluggedInOf(picked, readings),
        charging: readings.charging,
      };
    });
  } catch {
    return undefined;
  }
}
