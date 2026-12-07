import { createAdminClient } from "@/lib/db/server";
import { resolveOpenWeatherKey } from "@/lib/api-keys";
import { familyTimeZone } from "@/lib/family-time";
import { readFamilyWeather } from "@/lib/integration-weather";
import { SETTINGS_KEYS } from "@/lib/settings-keys";
import type { SignalHome, SignalWeather } from "./types";
import { getSnapshot } from "@/lib/ha/snapshot";
import type { HaIo } from "@/lib/home/ha-client";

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
export async function fetchHome(familyId: string, io: HaIo = {}): Promise<SignalHome | undefined> {
  try {
    const snapshot = await getSnapshot(familyId, io);
    if (snapshot.tokenRejected) return undefined;

    const states: Record<string, string> = {};
    const deviceClasses: Record<string, string> = {};
    for (const entity of snapshot.states) {
      const id = entity.entity_id;
      if (!id.startsWith("binary_sensor.") && !id.startsWith("input_boolean.")) continue;
      states[id] = entity.state;
      const deviceClass = entity.attributes.device_class;
      if (typeof deviceClass === "string") deviceClasses[id] = deviceClass;
    }
    return { states, deviceClasses };
  } catch {
    return undefined;
  }
}
