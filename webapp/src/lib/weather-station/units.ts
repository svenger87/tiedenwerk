/**
 * A station's value and unit as its maker writes them, in the units of
 * StationReading. An unknown unit is no value: guessing would show 70 °F as
 * 70 °C. Pure.
 */

import type { StationMeasure } from "./types";

type Convert = (value: number) => number;
const same: Convert = (v) => v;
const times = (factor: number): Convert => (v) => v * factor;

const TEMPERATURE: Record<string, Convert> = {
  "°c": same, c: same,
  "°f": (v) => ((v - 32) * 5) / 9, f: (v) => ((v - 32) * 5) / 9,
  k: (v) => v - 273.15,
};
const SPEED: Record<string, Convert> = {
  "km/h": same, kmh: same, "m/s": times(3.6), mph: times(1.609344), "mi/h": times(1.609344),
  kn: times(1.852), kt: times(1.852), kts: times(1.852), "ft/s": times(1.09728),
};
const PRESSURE: Record<string, Convert> = {
  hpa: same, mbar: same, pa: times(0.01), kpa: times(10), cbar: times(10), bar: times(1000),
  inhg: times(33.8638866667), mmhg: times(1.33322387415), psi: times(68.9475729318),
};
const RAIN: Record<string, Convert> = { mm: same, cm: times(10), in: times(25.4), '"': times(25.4), "l/m2": same };
const RATE: Record<string, Convert> = { "mm/h": same, "mm/hr": same, "in/h": times(25.4), "in/hr": times(25.4), "mm/d": times(1 / 24), "in/d": times(25.4 / 24) };
const PERCENT: Record<string, Convert> = { "%": same };
const DEGREES: Record<string, Convert> = { "°": same, "": same, deg: same };
const UV: Record<string, Convert> = { "": same, "uv index": same, uvi: same, index: same };
const SOLAR: Record<string, Convert> = { "w/m2": same };

const UNITS: Record<StationMeasure, Record<string, Convert>> = {
  temperatureC: TEMPERATURE, feelsLikeC: TEMPERATURE, dewPointC: TEMPERATURE,
  humidityPct: PERCENT, pressureHpa: PRESSURE, windKmh: SPEED, gustKmh: SPEED, windDeg: DEGREES,
  rainTodayMm: RAIN, rainRateMmH: RATE, uvIndex: UV, solarWm2: SOLAR,
};

function converter(measure: StationMeasure, unit: unknown): Convert | undefined {
  if (unit !== undefined && unit !== null && typeof unit !== "string") return undefined;
  const name = (unit ?? "").trim().toLowerCase().replace("²", "2").replace("℃", "°c").replace("℉", "°f");
  return Object.hasOwn(UNITS[measure], name) ? UNITS[measure][name] : undefined;
}

export const unitFits = (measure: StationMeasure, unit: unknown): boolean => converter(measure, unit) !== undefined;

/** A number as makers send it, often as text. Empty text is no value, and not the 0 that Number("") makes of it. */
export function numberFrom(raw: unknown): number | undefined {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw !== "string" || !/^\s*[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

export function toStationUnit(measure: StationMeasure, raw: unknown, unit: unknown): number | undefined {
  const value = numberFrom(raw);
  const convert = converter(measure, unit);
  return value === undefined || !convert ? undefined : convert(value);
}
