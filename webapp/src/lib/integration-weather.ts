/**
 * `GET /api/integration/v1/weather`: the family's weather for an assistant.
 *
 * The same place, units and language the Weather widget asks for, fetched
 * through lib/weather-provider — so a question from ChatGPT or Claude lands on
 * the cache entry the widget already filled (current conditions 10 minutes,
 * forecast 30) and costs no provider quota of its own while a board is showing
 * the widget. Two provider requests at most, run together, whatever is asked.
 *
 * The difference from the widget is whose calendar the days are on. The widget
 * groups the 3-hour steps by the weather location's day; an assistant answering
 * "Thursday" means the family's Thursday, so here a step belongs to the date it
 * falls on in the family's time zone (Settings → Language). For a family whose
 * weather is its own town these are the same days.
 *
 * Pure apart from `WeatherIo`, which the route fills with the database and the
 * real `fetch`, and the specs with stubs.
 */

import { familyDateKey } from "@/lib/family-time";
import { SETTINGS_KEYS } from "@/lib/settings-keys";
import { precipitationForDisplay, pressureUnit, toUnitSystem, unitLabels, windSpeedForDisplay, type UnitSystem } from "@/lib/weather-units";
import {
  dayRainChance, fetchOpenWeather, groupForecastByDay, mapCondition, middayItem, OpenWeatherError, placeFrom,
  STEPS_PER_DAY, weatherLang, withoutPartialLastDay, type OpenWeatherCurrent, type OpenWeatherForecast, type OpenWeatherForecastItem, type WeatherPlace,
} from "@/lib/weather-provider";
import { stationWeather, withStation, type StationNow } from "@/lib/weather-station/merge";
import type { PressureTrend, StationReading } from "@/lib/weather-station/types";

export interface WeatherIo {
  /** A `settings` value of this family, or null when there is none. */
  setting: (key: string) => Promise<unknown>;
  /** The family's IANA time zone. */
  timeZone: () => Promise<string>;
  /** The OpenWeatherMap key (the family's, else the server's), or undefined when neither has one. */
  apiKey: () => Promise<string | undefined> | string | undefined;
  fetch: typeof fetch;
  now: () => Date;
  /** The family's own weather station, or null without one. */
  station?: () => Promise<StationNow | null>;
}

/** Why there is no forecast; stable, an assistant may branch on it. */
export type WeatherUnavailableReason = "weather_not_configured" | "location_not_found";

export interface WeatherDay {
  date: string;
  temp_min: number;
  temp_max: number;
  condition: string;
  condition_code: string;
  rain_chance_pct: number;
  rain_amount: number;
  snow_amount: number;
  partial: boolean;
}

export interface WeatherHour {
  time: string;
  temperature: number;
  condition: string;
  condition_code: string;
  rain_chance_pct: number;
}

/** Null only beside a station of the family's own: what it does not measure, and its service does not say. */
export interface WeatherCurrent {
  temperature: number | null;
  feels_like: number | null;
  condition: string | null;
  condition_code: string | null;
  humidity_pct: number | null;
  wind_speed: number | null;
  observed_at: string | null;
  station?: WeatherStationNow;
}

/** What the family's own station has beyond the fields above, each only if it measures it. */
export interface WeatherStationNow {
  measured_at: string;
  gust_speed?: number;
  wind_direction_deg?: number;
  rain_today?: number;
  rain_rate?: number;
  pressure?: number;
  pressure_unit?: string;
  pressure_trend?: PressureTrend;
  uv_index?: number;
  low_today?: number;
  high_today?: number;
}

export interface WeatherForecastBody {
  /** Null when only the family's own station has values. */
  location: string | null;
  time_zone: string;
  units: { system: UnitSystem; temperature: string; wind_speed: string; precipitation: string };
  current: WeatherCurrent | null;
  daily: WeatherDay[];
  hourly_today: WeatherHour[];
  fetched_at: string;
  /** Only when the family's own station has values and the weather service has none: why. */
  forecast_unavailable?: WeatherUnavailableReason | "upstream_unavailable";
}

export type WeatherResult =
  | { status: 200; body: WeatherForecastBody }
  | { status: 404; body: { error: string; code: "not_found"; reason: WeatherUnavailableReason } }
  | { status: 502; body: { error: string; code: "upstream_unavailable" }; cause: unknown };

const notConfigured = (why: string): WeatherResult => ({
  status: 404,
  body: { error: `Weather isn't set up in Tiedenwerk yet: ${why}`, code: "not_found", reason: "weather_not_configured" },
});

/**
 * The place the widget would ask about, from the `weather_location` setting —
 * coordinates when the setting says so and has both, otherwise the city.
 *
 * No fallback, as on the weather card: an assistant telling a family in Lyon
 * that it will stay dry on the strength of another city's forecast is worse
 * than saying nothing.
 */
export function familyWeatherPlace(value: unknown): WeatherPlace | null {
  if (!value || typeof value !== "object") return null;
  const v = value as { type?: unknown; city?: unknown; lat?: unknown; lon?: unknown };
  const coords = v.type === "coordinates";
  const where = placeFrom(coords ? v.lat : null, coords ? v.lon : null, v.city);
  return where.ok ? where.place : null;
}

function hourIn(timeZone: string): (dt: number) => number {
  const format = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" });
  return (dt) => Number(format.format(new Date(dt * 1000)));
}

function clockIn(timeZone: string): (dt: number) => string {
  const format = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return (dt) => format.format(new Date(dt * 1000));
}

function summariseDay(
  date: string, items: OpenWeatherForecastItem[], hourOf: (dt: number) => number, lang: string, units: UnitSystem,
): WeatherDay {
  const temps = items.map((i) => i.main.temp);
  const midday = middayItem(items, hourOf);
  const rain = items.reduce((sum, i) => sum + (i.rain?.["3h"] || 0), 0);
  const snow = items.reduce((sum, i) => sum + (i.snow?.["3h"] || 0), 0);
  return {
    date,
    temp_min: Math.round(Math.min(...temps)),
    temp_max: Math.round(Math.max(...temps)),
    condition: mapCondition(midday.weather[0].main, lang),
    condition_code: midday.weather[0].main,
    rain_chance_pct: dayRainChance(items),
    rain_amount: precipitationForDisplay(rain, units),
    snow_amount: precipitationForDisplay(snow, units),
    partial: items.length < STEPS_PER_DAY,
  };
}

function shapeCurrent(data: OpenWeatherCurrent, lang: string, units: UnitSystem): WeatherCurrent {
  return {
    temperature: Math.round(data.main.temp),
    feels_like: Math.round(data.main.feels_like),
    condition: mapCondition(data.weather[0].main, lang),
    condition_code: data.weather[0].main,
    humidity_pct: data.main.humidity,
    wind_speed: windSpeedForDisplay(data.wind.speed, units),
    observed_at: typeof data.dt === "number" ? new Date(data.dt * 1000).toISOString() : null,
  };
}

/** The weather now with the station's values in it, by the same rules as the weather card (lib/weather-station/merge.ts). */
function currentWithStation(
  service: WeatherCurrent | null, station: Extract<StationNow, { quiet: false }>, units: UnitSystem, now: Date,
): WeatherCurrent | null {
  const { reading } = station;
  const block = stationWeather(station, units, now.getTime());
  const values = withStation(
    service
      ? { temp: service.temperature, feelsLike: service.feels_like, humidity: service.humidity_pct, windSpeed: service.wind_speed }
      : { temp: null, feelsLike: null, humidity: null, windSpeed: null },
    reading, units,
  );
  const said = (value: number | null | undefined) => value ?? null;
  const measured = (["temperatureC", "feelsLikeC", "humidityPct", "windKmh", "gustKmh", "rainTodayMm", "rainRateMmH", "pressureHpa", "uvIndex"] satisfies (keyof StationReading)[])
    .some((m) => reading[m] !== undefined);
  // Only a greenhouse: nothing about the weather.
  if (!measured) return service;
  const extras: Partial<WeatherStationNow> = {
    gust_speed: block.gustSpeed, wind_direction_deg: block.windDeg, rain_today: block.rainToday, rain_rate: block.rainRate,
    pressure: block.pressure, pressure_unit: block.pressure === undefined ? undefined : pressureUnit(units),
    pressure_trend: block.pressureTrend, uv_index: block.uvIndex, low_today: block.today?.low, high_today: block.today?.high,
  };
  return {
    temperature: said(values.temp),
    feels_like: said(values.feelsLike),
    condition: service?.condition ?? null,
    condition_code: service?.condition_code ?? null,
    humidity_pct: said(values.humidity),
    wind_speed: said(values.windSpeed),
    // When the temperature was measured, whoever measured it.
    observed_at: reading.temperatureC !== undefined || !service ? reading.measuredAt : service.observed_at,
    station: {
      measured_at: reading.measuredAt,
      ...Object.fromEntries(Object.entries(extras).filter(([, value]) => value !== undefined)),
    },
  };
}

/**
 * The family's weather. While its own station has values they take the
 * service's place in `current`, and are the answer even when the service has
 * none; a quiet station changes nothing.
 */
export async function readFamilyWeather(io: WeatherIo): Promise<WeatherResult> {
  const [service, station] = await Promise.all([readServiceWeather(io), io.station?.()]);
  if (!station || station.quiet) return service;
  const now = io.now();
  if (service.status === 200) {
    const { body } = service;
    return { status: 200, body: { ...body, current: currentWithStation(body.current, station, body.units.system, now) } };
  }
  const [unitSetting, timeZone] = await Promise.all([io.setting(SETTINGS_KEYS.weatherUnits), io.timeZone()]);
  const units = toUnitSystem(unitSetting);
  const current = currentWithStation(null, station, units, now);
  if (!current) return service;
  return {
    status: 200,
    body: {
      location: null,
      time_zone: timeZone,
      units: unitsBody(units),
      current,
      daily: [],
      hourly_today: [],
      fetched_at: now.toISOString(),
      forecast_unavailable: service.status === 404 ? service.body.reason : "upstream_unavailable",
    },
  };
}

function unitsBody(system: UnitSystem): WeatherForecastBody["units"] {
  const labels = unitLabels(system);
  return { system, temperature: labels.temperature, wind_speed: labels.speed, precipitation: labels.precipitation };
}

async function readServiceWeather(io: WeatherIo): Promise<WeatherResult> {
  const apiKey = await io.apiKey();
  if (!apiKey) return notConfigured("no OpenWeatherMap API key is set, in Settings or on the server.");

  const [location, unitSetting, localeSetting, timeZone] = await Promise.all([
    io.setting(SETTINGS_KEYS.weatherLocation),
    io.setting(SETTINGS_KEYS.weatherUnits),
    io.setting(SETTINGS_KEYS.locale),
    io.timeZone(),
  ]);
  const place = familyWeatherPlace(location);
  if (!place) return notConfigured("no weather location is chosen in Settings → Weather.");

  const units = toUnitSystem(unitSetting);
  const lang = weatherLang(localeSetting);

  // Both at once; current conditions are a nice-to-have, the forecast is not.
  const [forecast, current] = await Promise.allSettled([
    fetchOpenWeather<OpenWeatherForecast>("forecast", place, units, lang, apiKey, io.fetch),
    fetchOpenWeather<OpenWeatherCurrent>("weather", place, units, lang, apiKey, io.fetch),
  ]);

  if (forecast.status === "rejected") {
    if (forecast.reason instanceof OpenWeatherError && forecast.reason.status === 404) {
      return {
        status: 404,
        body: {
          error: "The weather service does not know the location chosen in Settings → Weather.",
          code: "not_found",
          reason: "location_not_found",
        },
      };
    }
    return {
      status: 502,
      body: { error: "The weather service could not be reached — try again later.", code: "upstream_unavailable" },
      cause: forecast.reason,
    };
  }

  const now = io.now();
  const today = familyDateKey(now, timeZone);
  const hourOf = hourIn(timeZone);
  const clockOf = clockIn(timeZone);
  const dayOf = (dt: number) => familyDateKey(new Date(dt * 1000), timeZone);
  const data = forecast.value;

  return {
    status: 200,
    body: {
      location: data.city?.name || ("city" in place ? place.city : `${place.lat}, ${place.lon}`),
      time_zone: timeZone,
      units: unitsBody(units),
      current: current.status === "fulfilled" ? shapeCurrent(current.value, lang, units) : null,
      // The same rule as the widget: no partial last day (weather-provider.ts).
      daily: withoutPartialLastDay(groupForecastByDay(data.list, dayOf))
        .filter(([date]) => date >= today)
        .map(([date, items]) => summariseDay(date, items, hourOf, lang, units)),
      hourly_today: data.list
        .filter((item) => dayOf(item.dt) === today)
        .map((item) => ({
          time: clockOf(item.dt),
          temperature: Math.round(item.main.temp),
          condition: mapCondition(item.weather[0].main, lang),
          condition_code: item.weather[0].main,
          rain_chance_pct: Math.round(item.pop * 100),
        })),
      fetched_at: now.toISOString(),
    },
  };
}
