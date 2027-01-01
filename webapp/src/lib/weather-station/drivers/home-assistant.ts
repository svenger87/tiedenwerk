/**
 * Any station Home Assistant already has: the family picks an entity per
 * measure, and a pair per extra sensor. The address and token are the Home
 * Assistant connection's own, so this driver keeps no secret.
 */

import { z } from "zod";
import { getHaStates, type HaState } from "@/lib/home/ha-client";
import { HomeUnavailable } from "@/lib/home/errors";
import { WEATHER_EXPIRED_MS } from "@/lib/weather-age";
import { numberFrom, toStationUnit, unitFits } from "../units";
import { STATION_MEASURES, StationError, type StationDriver, type StationMeasure, type StationReading, type StationSensor } from "../types";
import { MAX_STATION_SENSORS } from "../check";

const entity = z.string().max(255).regex(/^sensor\.[a-z0-9_]+$/);
const battery = z.string().max(255).regex(/^(binary_)?sensor\.[a-z0-9_]+$/);

const sensor = z
  .strictObject({ temperatureC: entity.optional(), humidityPct: entity.optional(), battery: battery.optional() })
  .refine((s) => s.temperatureC || s.humidityPct || s.battery);

const shape = z
  .strictObject({
    entities: z.partialRecord(z.enum(STATION_MEASURES), entity),
    sensors: z.array(sensor).max(MAX_STATION_SENSORS).default([]),
  })
  .refine((c) => Object.keys(c.entities).length + c.sensors.length > 0)
  .refine((c) => new Set(c.sensors.map(haSensorKey)).size === c.sensors.length);

export type HaStationConfig = z.infer<typeof shape>;

/** A sensor is known by its first entity. */
export const haSensorKey = (s: z.infer<typeof sensor>): string => (s.temperatureC ?? s.humidityPct ?? s.battery)!;

/** A battery below this is low, where Home Assistant gives a percentage. */
const LOW_BATTERY_PCT = 20;

/**
 * Home Assistant often dates a change and not a report: MQTT stays silent
 * about a value that is the same, and the live connection never says. So a
 * balcony thermometer on a calm night looks as old as its last step. It is
 * believed for as long as any weather counts as "now" in this app.
 */
export const HA_QUIET_AFTER_MS = WEATHER_EXPIRED_MS;
/** Pressure, humidity, wind and the extra sensors can stand still for hours, but not for a day. */
const STANDS_STILL_MS = 24 * 60 * 60_000;
const TEMPERATURES: ReadonlySet<StationMeasure> = new Set(["temperatureC", "feelsLikeC", "dewPointC"]);

/** When the value was last known to be true: reported, or else changed. 0 when it has no date. */
const seenAt = (state: HaState): number => Math.max(Date.parse(state.last_reported ?? "") || 0, Date.parse(state.last_updated ?? "") || 0);

/** Whether a measure with this date still says something about now, beside others that do. */
function stillTrue(measure: StationMeasure, value: number, at: number, now: number): boolean {
  // It can be dry for weeks.
  if (value === 0 && (measure === "rainTodayMm" || measure === "rainRateMmH")) return true;
  return now - at <= (TEMPERATURES.has(measure) ? HA_QUIET_AFTER_MS : STANDS_STILL_MS);
}

const unitOf = (state: HaState) => state.attributes.unit_of_measurement;
const valueOf = (measure: StationMeasure, state: HaState | undefined) =>
  state && toStationUnit(measure, state.state, unitOf(state));

export const haName = (state: HaState | undefined): string | undefined => {
  const name = state?.attributes.friendly_name;
  return typeof name === "string" && name.trim() ? name.trim() : undefined;
};

function batteryLow(state: HaState | undefined): boolean | undefined {
  if (!state) return undefined;
  if (state.entity_id.startsWith("binary_sensor.")) return state.state === "on" ? true : state.state === "off" ? false : undefined;
  const percent = unitOf(state) === "%" ? numberFrom(state.state) : undefined;
  return percent === undefined ? undefined : percent < LOW_BATTERY_PCT;
}

/**
 * The chosen entities as a reading, or null when none of them has a value.
 *
 * It is dated by what measures the weather: a living room that reports does
 * not make the garden's temperature new. The extra sensors date it only when
 * nothing else can, and a battery only when they cannot either. While the
 * station is alive, a value of its own that is long dead is left out.
 */
export function haReading(config: HaStationConfig, states: ReadonlyMap<string, HaState>, now: number): StationReading | null {
  const newest = { measure: 0, sensor: 0, battery: 0 };
  const seen = (kind: keyof typeof newest, state: HaState) => {
    newest[kind] = Math.max(newest[kind], seenAt(state));
  };
  const reading: StationReading = { measuredAt: "", sensors: [] };
  for (const measure of STATION_MEASURES) {
    const id = config.entities[measure];
    const state = id ? states.get(id) : undefined;
    const value = valueOf(measure, state);
    if (!state || value === undefined) continue;
    reading[measure] = value;
    seen("measure", state);
  }
  if (now - newest.measure <= HA_QUIET_AFTER_MS) {
    for (const measure of STATION_MEASURES) {
      const value = reading[measure];
      if (value !== undefined && !stillTrue(measure, value, seenAt(states.get(config.entities[measure]!)!), now)) delete reading[measure];
    }
  }
  const recent = (state: HaState | undefined) => (state && now - seenAt(state) <= STANDS_STILL_MS ? state : undefined);
  for (const chosen of config.sensors) {
    const temperature = chosen.temperatureC ? states.get(chosen.temperatureC) : undefined;
    const humidity = chosen.humidityPct ? states.get(chosen.humidityPct) : undefined;
    const power = chosen.battery ? states.get(chosen.battery) : undefined;
    const out: StationSensor = { key: haSensorKey(chosen) };
    const name = haName(temperature) ?? haName(humidity) ?? haName(power);
    if (name) out.name = name;
    const values = [
      ["sensor", temperature, (out.temperatureC = valueOf("temperatureC", recent(temperature)))],
      ["sensor", humidity, (out.humidityPct = valueOf("humidityPct", recent(humidity)))],
      ["battery", power, (out.batteryLow = batteryLow(power))],
    ] as const;
    for (const [kind, state, value] of values) if (state && value !== undefined) seen(kind, state);
    if (values.some(([, , value]) => value !== undefined)) reading.sensors.push(out);
  }
  const at = newest.measure || newest.sensor || newest.battery;
  return at === 0 ? null : { ...reading, measuredAt: new Date(at).toISOString() };
}

export const homeAssistantStation: StationDriver<HaStationConfig> = {
  id: "home_assistant",
  secretFields: [],
  singleStation: true,
  quietAfterMs: HA_QUIET_AFTER_MS,
  parseConfig: (input) => shape.safeParse(input).data ?? null,
  find: async () => [{ id: "home_assistant", name: "Home Assistant" }],
  async read(config, _stationId, { familyId, now }) {
    const ids = [
      ...Object.values(config.entities),
      ...config.sensors.flatMap((s) => [s.temperatureC, s.humidityPct, s.battery]),
    ].filter((id): id is string => id !== undefined);
    let states: Map<string, HaState>;
    try {
      states = await getHaStates(familyId, ids);
    } catch (err) {
      throw new StationError(err instanceof HomeUnavailable ? "not_connected" : "unreachable");
    }
    const reading = haReading(config, states, now());
    if (!reading) throw new StationError("no_values");
    return reading;
  },
};

// ── What to offer in Settings ───────────────────────────────────────────

/** An entity the family can choose, with the measures its kind and unit fit. */
export interface HaStationEntity {
  id: string;
  name: string;
  /** As Home Assistant shows it. */
  value: string;
  unit: string;
  fits: StationMeasure[];
  battery: boolean;
}
export interface HaStationEntities {
  entities: HaStationEntity[];
  /** The likeliest entity per measure; only where its name says so. */
  suggested: Partial<Record<StationMeasure, string>>;
}

const CLASSES: Partial<Record<string, readonly StationMeasure[]>> = {
  temperature: ["temperatureC", "feelsLikeC", "dewPointC"],
  humidity: ["humidityPct"],
  atmospheric_pressure: ["pressureHpa"],
  pressure: ["pressureHpa"],
  wind_speed: ["windKmh", "gustKmh"],
  speed: ["windKmh", "gustKmh"],
  wind_direction: ["windDeg"],
  precipitation: ["rainTodayMm"],
  precipitation_intensity: ["rainRateMmH"],
  irradiance: ["solarWm2"],
};
/** For the measures Home Assistant has no class for, or only since lately. */
const BY_NAME: readonly [StationMeasure, RegExp][] = [
  ["uvIndex", /(^|[^a-z])uvi?([^a-z]|$)/],
  ["windDeg", /wind.*(dir|richt|bearing)/],
];

const OUTDOOR = /outdoor|outside|au(ss|ß)en|garten|garden|balkon|balcony|ext[eé]rieur|station|wetter|weather/;
const FEELS = /feels|apparent|gef(ü|ue)hlt|wind.?chill|heat.?index|ressenti/;
const DEW = /dew|taupunkt|ros[eé]e/;
const GUST = /gust|b(ö|oe)e|rafale/;
/** What a name must say, and must not, for a measure to be suggested. */
const SAYS: Record<StationMeasure, { yes: RegExp; no?: RegExp }> = {
  temperatureC: { yes: OUTDOOR, no: new RegExp(`${FEELS.source}|${DEW.source}|indoor|innen`) },
  feelsLikeC: { yes: FEELS },
  dewPointC: { yes: DEW },
  humidityPct: { yes: OUTDOOR, no: /indoor|innen|soil|boden/ },
  pressureHpa: { yes: /relativ|sea.?level|baro|luftdruck|air.?pressure|atmospheric/, no: /absol/ },
  windKmh: { yes: /wind/, no: new RegExp(`${GUST.source}|max`) },
  gustKmh: { yes: GUST, no: /max/ },
  windDeg: { yes: /wind/ },
  rainTodayMm: { yes: /daily|today|heute|t(ä|ae)glich|jour/ },
  rainRateMmH: { yes: /rate|intensit|rain|regen|pluie/ },
  uvIndex: { yes: /uv/ },
  solarWm2: { yes: /solar|sonne|irradiance|radiation/ },
};

export function haStationEntities(states: readonly HaState[]): HaStationEntities {
  const entities: HaStationEntity[] = [];
  const suggested: HaStationEntities["suggested"] = {};
  for (const state of [...states].sort((a, b) => a.entity_id.localeCompare(b.entity_id))) {
    const { entity_id: id } = state;
    if (!entity.safeParse(id).success && !battery.safeParse(id).success) continue;
    const kind = String(state.attributes.device_class ?? "");
    const isBattery = kind === "battery";
    const words = `${id.slice(id.indexOf(".") + 1)} ${haName(state) ?? ""}`.toLowerCase();
    const fits = id.startsWith("sensor.")
      ? [...new Set([...(CLASSES[kind] ?? []), ...BY_NAME.flatMap(([m, name]) => (name.test(words) ? [m] : []))])]
          .filter((m) => unitFits(m, unitOf(state)))
      : [];
    if (fits.length === 0 && !isBattery) continue;
    const unit = unitOf(state);
    entities.push({ id, name: haName(state) ?? id, value: state.state, unit: typeof unit === "string" ? unit : "", fits, battery: isBattery });
    for (const measure of fits) {
      const { yes, no } = SAYS[measure];
      if (yes.test(words) && !no?.test(words)) suggested[measure] ??= id;
    }
  }
  return { entities, suggested };
}
