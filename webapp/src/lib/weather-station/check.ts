/**
 * Which values of a reading are believed. A loose cable reads -140 °F and a
 * sensor starting up 0 hPa; such a value is left out, never shown or stored.
 * Pure.
 */

import { STATION_MEASURES, type StationMeasure, type StationReading, type StationSensor } from "./types";

/** What can happen outdoors on Earth, records included. */
export const STATION_RANGES: Record<StationMeasure, readonly [number, number]> = {
  temperatureC: [-90, 60],
  feelsLikeC: [-110, 80],
  dewPointC: [-100, 40],
  humidityPct: [0, 100],
  pressureHpa: [850, 1090],
  windKmh: [0, 410],
  gustKmh: [0, 450],
  windDeg: [0, 360],
  rainTodayMm: [0, 2000],
  rainRateMmH: [0, 2500],
  uvIndex: [0, 25],
  solarWm2: [0, 2000],
};

/** A greenhouse or a sauna is warmer than any weather, a freezer as cold as the coldest. */
const SENSOR_TEMPERATURE = [-90, 120] as const;

export const MAX_STATION_SENSORS = 40;
/** A station's clock may be this far ahead of the server's. */
export const CLOCK_AHEAD_MS = 5 * 60_000;

const within = (value: unknown, [low, high]: readonly [number, number]): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= low && value <= high;

const text = (value: unknown, most: number): string | undefined =>
  (typeof value === "string" && value.trim().slice(0, most)) || undefined;

function checkSensor(sensor: StationSensor): StationSensor | null {
  if (typeof sensor.key !== "string" || sensor.key === "") return null;
  const out: StationSensor = { key: sensor.key };
  const name = text(sensor.name, 80);
  if (name) out.name = name;
  if (within(sensor.temperatureC, SENSOR_TEMPERATURE)) out.temperatureC = sensor.temperatureC;
  if (within(sensor.humidityPct, STATION_RANGES.humidityPct)) out.humidityPct = sensor.humidityPct;
  if (typeof sensor.batteryLow === "boolean") out.batteryLow = sensor.batteryLow;
  return out;
}

/** The reading without what cannot be; null when its time is unreadable or ahead, so its age cannot be told. */
export function checkReading(reading: StationReading, now: number): StationReading | null {
  const at = Date.parse(reading.measuredAt);
  if (!Number.isFinite(at) || at > now + CLOCK_AHEAD_MS) return null;
  const out: StationReading = { measuredAt: new Date(Math.min(at, now)).toISOString(), sensors: [] };
  for (const measure of STATION_MEASURES) {
    const value = reading[measure];
    if (within(value, STATION_RANGES[measure])) out[measure] = value;
  }
  const seen = new Set<string>();
  for (const sensor of reading.sensors.slice(0, MAX_STATION_SENSORS)) {
    const checked = checkSensor(sensor);
    if (!checked || seen.has(checked.key)) continue;
    seen.add(checked.key);
    out.sensors.push(checked);
  }
  return out;
}

/** Whether there is anything in it to show. */
export const hasValues = (reading: StationReading): boolean =>
  STATION_MEASURES.some((m) => reading[m] !== undefined) ||
  reading.sensors.some((s) => s.temperatureC !== undefined || s.humidityPct !== undefined || s.batteryLow !== undefined);
