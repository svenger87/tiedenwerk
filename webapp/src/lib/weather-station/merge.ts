/**
 * The station's values over the weather service's. Pure.
 *
 * The station gives what it measures; the sky, the forecast, the day's range
 * and the sun times stay with the service. Two rules keep a mix honest: wind
 * speed and direction come from one source, and a "feels like" belongs to the
 * temperature it was worked out from, so the service's goes when the
 * temperature is the station's.
 */

import { createHash } from "node:crypto";
import {
  kmhForDisplay, precipitationForDisplay, pressureForDisplay, temperatureForDisplay, type UnitSystem,
} from "@/lib/weather-units";
import type { SensorChoice } from "./config";
import type { StationReading, StationSensor, StationWeather, StationWeatherSensor } from "./types";
import { trendOf } from "./trend";

/** The station as the service (service.ts) knows it, in metric. */
export type StationNow = {
  name?: string;
  choices: readonly SensorChoice[];
} & (
  | { quiet: true; since: string | null }
  | { quiet: false; reading: StationReading; pressureChangeHpa: number | null; today: { lowC: number; highC: number } | null }
);

/** The part of an answer about the weather now that a station can replace, in display units. */
export interface CurrentWeather {
  temp?: number;
  feelsLike?: number;
  humidity?: number;
  windSpeed?: number;
  windDeg?: number;
}

const given = <K extends string>(key: K, value: number | undefined, show: (v: number) => number = (v) => v) =>
  (value === undefined ? {} : { [key]: show(value) }) as { [P in K]?: number };

/** What the station replaces. A key with undefined takes the service's value away. */
export function stationOverrides(reading: StationReading, units: UnitSystem): CurrentWeather {
  const degrees = (c: number) => Math.round(temperatureForDisplay(c, units)) + 0;
  const out: CurrentWeather = {};
  if (reading.temperatureC !== undefined) {
    out.temp = degrees(reading.temperatureC);
    out.feelsLike = undefined;
  }
  if (reading.feelsLikeC !== undefined) out.feelsLike = degrees(reading.feelsLikeC);
  if (reading.humidityPct !== undefined) out.humidity = Math.round(reading.humidityPct);
  if (reading.windKmh !== undefined) {
    out.windSpeed = kmhForDisplay(reading.windKmh, units);
    out.windDeg = reading.windDeg;
  }
  return out;
}

/** `weather` with the station's values over it; what a station takes away is gone, not undefined. */
export function withStation<T extends object>(weather: T, reading: StationReading, units: UnitSystem): T {
  const merged = Object.entries({ ...weather, ...stationOverrides(reading, units) });
  return Object.fromEntries(merged.filter(([, value]) => value !== undefined)) as T;
}

/** A sensor under the family's name for it. */
export function sensorWeather(sensor: StationSensor, choice: SensorChoice | undefined, units: UnitSystem): StationWeatherSensor {
  const name = choice?.name || sensor.name;
  return {
    // A maker's key can hold a device's hardware address, which no screen needs.
    id: createHash("sha256").update(sensor.key).digest("hex").slice(0, 12),
    ...(name ? { name } : {}),
    ...given("temperature", sensor.temperatureC, (c) => temperatureForDisplay(c, units)),
    ...given("humidity", sensor.humidityPct, Math.round),
    ...(sensor.batteryLow === undefined ? {} : { batteryLow: sensor.batteryLow }),
  };
}

/** The station's own block of an answer. */
export function stationWeather(station: StationNow, units: UnitSystem, now: number): StationWeather {
  const name = station.name ? { name: station.name } : {};
  if (station.quiet) return { ...name, quiet: true, ...(station.since ? { quietSince: station.since } : {}), sensors: [] };
  const { reading, pressureChangeHpa, today } = station;
  const degrees = (c: number) => temperatureForDisplay(c, units);
  const rain = (mm: number) => precipitationForDisplay(mm, units);
  const choices = new Map(station.choices.map((c) => [c.key, c]));
  return {
    ...name,
    quiet: false,
    measuredAt: reading.measuredAt,
    ageMs: Math.max(0, now - Date.parse(reading.measuredAt)),
    ...given("temperature", reading.temperatureC, degrees),
    ...given("feelsLike", reading.feelsLikeC, degrees),
    ...given("dewPoint", reading.dewPointC, degrees),
    ...given("humidity", reading.humidityPct, Math.round),
    ...given("windSpeed", reading.windKmh, (v) => kmhForDisplay(v, units)),
    ...given("gustSpeed", reading.gustKmh, (v) => kmhForDisplay(v, units)),
    ...given("windDeg", reading.windDeg),
    ...given("rainToday", reading.rainTodayMm, rain),
    ...given("rainRate", reading.rainRateMmH, rain),
    ...given("pressure", reading.pressureHpa, (v) => pressureForDisplay(v, units)),
    ...(pressureChangeHpa === null
      ? {}
      : { pressureTrend: trendOf(pressureChangeHpa), pressureChange: pressureForDisplay(pressureChangeHpa, units) }),
    ...given("uvIndex", reading.uvIndex, (v) => Math.round(v * 10) / 10),
    ...given("solarWm2", reading.solarWm2, Math.round),
    ...(today ? { today: { low: degrees(today.lowC), high: degrees(today.highC) } } : {}),
    sensors: reading.sensors
      // A sensor nobody has decided about yet is shown.
      .filter((s) => choices.get(s.key)?.shown !== false)
      .map((s) => sensorWeather(s, choices.get(s.key), units)),
  };
}
