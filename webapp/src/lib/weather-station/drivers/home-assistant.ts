/**
 * Any station Home Assistant already has: the family picks an entity per
 * measure, and a pair per extra sensor. The address and token are the Home
 * Assistant connection's own, so this driver keeps no secret.
 */

import { z } from "zod";
import { getHaStates, type HaState } from "@/lib/home/ha-client";
import { HomeUnavailable } from "@/lib/home/errors";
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

/** The chosen entities as a reading, or null when none of them has a value. */
export function haReading(config: HaStationConfig, states: ReadonlyMap<string, HaState>): StationReading | null {
  let newest = 0;
  // Home Assistant dates a change, not a report: a steady temperature keeps
  // its old date. The station is alive as long as any of its values moves.
  const seen = (state: HaState | undefined) => {
    newest = Math.max(newest, Date.parse(state?.last_updated ?? "") || 0);
  };
  const reading: StationReading = { measuredAt: "", sensors: [] };
  for (const measure of STATION_MEASURES) {
    const id = config.entities[measure];
    const state = id ? states.get(id) : undefined;
    const value = valueOf(measure, state);
    if (value === undefined) continue;
    reading[measure] = value;
    seen(state);
  }
  for (const chosen of config.sensors) {
    const temperature = chosen.temperatureC ? states.get(chosen.temperatureC) : undefined;
    const humidity = chosen.humidityPct ? states.get(chosen.humidityPct) : undefined;
    const power = chosen.battery ? states.get(chosen.battery) : undefined;
    const out: StationSensor = { key: haSensorKey(chosen) };
    const name = haName(temperature) ?? haName(humidity) ?? haName(power);
    if (name) out.name = name;
    const values = [
      [temperature, (out.temperatureC = valueOf("temperatureC", temperature))],
      [humidity, (out.humidityPct = valueOf("humidityPct", humidity))],
      [power, (out.batteryLow = batteryLow(power))],
    ] as const;
    for (const [state, value] of values) if (value !== undefined) seen(state);
    if (values.some(([, value]) => value !== undefined)) reading.sensors.push(out);
  }
  if (newest === 0) return null;
  return { ...reading, measuredAt: new Date(newest).toISOString() };
}

export const homeAssistantStation: StationDriver<HaStationConfig> = {
  id: "home_assistant",
  secretFields: [],
  singleStation: true,
  parseConfig: (input) => shape.safeParse(input).data ?? null,
  find: async () => [{ id: "home_assistant", name: "Home Assistant" }],
  async read(config, _stationId, { familyId }) {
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
    const reading = haReading(config, states);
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
