import { expect, test } from "@playwright/test";
import { checkReading, hasValues } from "../src/lib/weather-station/check";
import { haReading, haStationEntities, homeAssistantStation, type HaStationConfig } from "../src/lib/weather-station/drivers/home-assistant";
import { stationWeather, withStation, type StationNow } from "../src/lib/weather-station/merge";
import { measuredToday, pressureChange, trendOf, type HistoryRow } from "../src/lib/weather-station/trend";
import { numberFrom, toStationUnit, unitFits } from "../src/lib/weather-station/units";
import { STATION_MEASURES, type StationReading } from "../src/lib/weather-station/types";
import { sensorPlace } from "../src/lib/weather-station/sensor-place";
import { uvLevel } from "../src/lib/weather-station/uv-level";
import { weatherPollMs } from "../src/lib/weather-age";
import { todayRange } from "../src/lib/weather-today";
import type { HaState } from "../src/lib/home/ha-client";

/**
 * A family's own weather station, the parts without a server: units, which
 * values are believed, the trend, what replaces the weather service's values,
 * and the reading out of Home Assistant. weather-station-service.spec.ts has
 * the rest.
 */

const NOW = Date.parse("2026-12-05T13:05:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();

test.describe("units", () => {
  for (const [measure, raw, unit, expected] of [
    ["temperatureC", "3.4", "°C", 3.4], ["temperatureC", "32", "°F", 0], ["temperatureC", -40, "°F", -40], ["temperatureC", "273.15", "K", 0],
    ["windKmh", "10", "km/h", 10], ["windKmh", "10", "m/s", 36], ["windKmh", "10", "mph", 16.09], ["gustKmh", "10", "kn", 18.52],
    ["pressureHpa", "29.92", "inHg", 1013.21], ["pressureHpa", "760", "mmHg", 1013.25], ["pressureHpa", "1008", "mbar", 1008], ["pressureHpa", "100800", "Pa", 1008],
    ["rainTodayMm", "0.5", "in", 12.7], ["rainTodayMm", "4.2", "mm", 4.2], ["rainRateMmH", "0.1", "in/h", 2.54], ["rainRateMmH", "0.6", "mm/h", 0.6],
    ["solarWm2", "120", "W/m²", 120], ["uvIndex", "0", "UV index", 0], ["uvIndex", 3, undefined, 3], ["windDeg", "225", "°", 225],
  ] as const) {
    test(`${raw} ${unit ?? "without a unit"} as ${measure}`, () => {
      expect(toStationUnit(measure, raw, unit)).toBeCloseTo(expected, 1);
    });
  }

  test("an unknown or missing unit is no value, and neither is a unit of something else", () => {
    for (const [measure, unit] of [["temperatureC", undefined], ["temperatureC", "%"], ["windKmh", "Beaufort"], ["pressureHpa", ""], ["rainTodayMm", "mm/h"], ["temperatureC", "constructor"]] as const) {
      expect(toStationUnit(measure, "12", unit), `${measure} ${unit}`).toBeUndefined();
      expect(unitFits(measure, unit)).toBe(false);
    }
  });

  test("0 is a number; no text at all, unknown and unavailable are not", () => {
    expect([numberFrom("0"), numberFrom(0), numberFrom("-0.5"), numberFrom("1e1")]).toEqual([0, 0, -0.5, 10]);
    for (const raw of ["", "  ", "unknown", "unavailable", "12 km", "0x10", "Infinity", null, true, NaN]) expect(numberFrom(raw), String(raw)).toBeUndefined();
  });
});

test.describe("what is believed", () => {
  const reading = (over: Partial<StationReading>): StationReading => ({ measuredAt: iso(NOW), sensors: [], ...over });

  test("an impossible value is left out, its neighbours stay, and 0 stays", () => {
    const checked = checkReading(reading({
      temperatureC: -95.5, humidityPct: 0, pressureHpa: 0, windKmh: 0, gustKmh: 900, windDeg: 0, rainTodayMm: -1, uvIndex: 0, solarWm2: NaN,
      sensors: [{ key: "a", temperatureC: 200, humidityPct: 46 }, { key: "a", temperatureC: 20 }, { key: "", temperatureC: 20 }],
    }), NOW)!;
    expect(checked).toEqual({
      measuredAt: iso(NOW), humidityPct: 0, windKmh: 0, windDeg: 0, uvIndex: 0, sensors: [{ key: "a", humidityPct: 46 }],
    });
    expect(hasValues(checked)).toBe(true);
    expect(hasValues(reading({ sensors: [{ key: "a", name: "Schuppen" }] }))).toBe(false);
  });

  test("a time that is no time, or well ahead, makes the whole reading unusable; a clock slightly ahead is now", () => {
    expect(checkReading(reading({ measuredAt: "gestern", temperatureC: 3 }), NOW)).toBeNull();
    expect(checkReading(reading({ measuredAt: iso(NOW + HOUR), temperatureC: 3 }), NOW)).toBeNull();
    expect(checkReading(reading({ measuredAt: iso(NOW + MIN), temperatureC: 3 }), NOW)?.measuredAt).toBe(iso(NOW));
  });
});

test.describe("the history", () => {
  const row = (at: number, pressureHpa: number | null, temperatureC: number | null = null): HistoryRow => ({ at, pressureHpa, temperatureC });

  test("the trend is against the value nearest to three hours ago, and there is none without one", () => {
    const rows = [row(NOW - 3.4 * HOUR, 1020), row(NOW - 3.1 * HOUR, 1011), row(NOW - 2.6 * HOUR, 1000), row(NOW - HOUR, 1008)];
    expect(pressureChange(1008, NOW, rows)).toBe(-3);
    expect(pressureChange(1008, NOW, [row(NOW - 2.4 * HOUR, 1011), row(NOW - 3.6 * HOUR, 1011), row(NOW - 3 * HOUR, null)])).toBeNull();
    expect(pressureChange(1008, NOW, [])).toBeNull();
  });

  test("less than one hPa is steady", () => {
    expect([1, 0.9, 0, -0.9, -1, 1012.3 - 1011.3].map(trendOf)).toEqual(["rising", "steady", "steady", "steady", "falling", "rising"]);
  });

  test("today's range counts from midnight with the value now, and is not claimed over a gap", () => {
    const dayStart = NOW - 4 * HOUR;
    const rows = [row(dayStart - HOUR, null, -9), row(dayStart + HOUR, null, 0.8), row(dayStart + 2.5 * HOUR, null, 4.1), row(dayStart + 3 * HOUR, 1008)];
    expect(measuredToday(3.4, NOW, dayStart, rows)).toEqual({ lowC: 0.8, highC: 4.1 });
    expect(measuredToday(5, NOW, dayStart, rows)).toEqual({ lowC: 0.8, highC: 5 });
    expect(measuredToday(3.4, NOW, dayStart, rows.slice(2))).toBeNull();
    expect(measuredToday(3.4, NOW, NOW - HOUR, [])).toEqual({ lowC: 3.4, highC: 3.4 });
  });
});

test.describe("the station over the weather service", () => {
  const service = { temp: 5, feelsLike: 1, condition: "Rain", humidity: 88, windSpeed: 17, windDeg: 200, high: 5, low: 1 };
  const merged = (over: Partial<StationReading>, units: "metric" | "imperial" = "metric") =>
    withStation(service, { measuredAt: iso(NOW), sensors: [], ...over }, units);

  test("the temperature takes the service's feels-like with it, unless the station has its own", () => {
    expect(merged({ temperatureC: 3.4 })).toEqual({ temp: 3, condition: "Rain", humidity: 88, windSpeed: 17, windDeg: 200, high: 5, low: 1 });
    expect(merged({ temperatureC: 3.4, feelsLikeC: -0.2 })).toMatchObject({ temp: 3, feelsLike: 0 });
    expect(merged({ humidityPct: 91 })).toEqual({ ...service, humidity: 91 });
  });

  test("wind speed and direction are from one source", () => {
    expect(merged({ windKmh: 0 })).toEqual({ temp: 5, feelsLike: 1, condition: "Rain", humidity: 88, windSpeed: 0, high: 5, low: 1 });
    expect(merged({ windKmh: 14, windDeg: 0 })).toMatchObject({ windSpeed: 14, windDeg: 0 });
    expect(merged({ windDeg: 90 })).toMatchObject({ windSpeed: 17, windDeg: 200 });
  });

  const live = (reading: Partial<StationReading>, over: Partial<Extract<StationNow, { quiet: false }>> = {}): StationNow => ({
    name: "Garten", choices: [], quiet: false, pressureChangeHpa: null, today: null,
    reading: { measuredAt: iso(NOW - 5 * MIN), sensors: [], ...reading }, ...over,
  });

  test("its own block: only what it has, in the family's units", () => {
    expect(stationWeather(live({ temperatureC: 3.44, rainTodayMm: 0 }), "metric", NOW)).toEqual({
      name: "Garten", quiet: false, measuredAt: iso(NOW - 5 * MIN), ageMs: 5 * MIN, temperature: 3.4, rainToday: 0, sensors: [],
    });
    const all = live(
      { temperatureC: 0, gustKmh: 31, pressureHpa: 1008, rainTodayMm: 4.2, rainRateMmH: 0.6, dewPointC: 2.1, solarWm2: 12.4, uvIndex: 0.24 },
      { pressureChangeHpa: -3.1, today: { lowC: -1, highC: 4.1 } },
    );
    expect(stationWeather(all, "metric", NOW)).toMatchObject({
      gustSpeed: 31, pressure: 1008, pressureTrend: "falling", pressureChange: -3, rainToday: 4.2, rainRate: 0.6, solarWm2: 12, uvIndex: 0.2, today: { low: -1, high: 4.1 },
    });
    expect(stationWeather(all, "imperial", NOW)).toMatchObject({
      temperature: 32, gustSpeed: 19, pressure: 29.77, pressureChange: -0.09, rainToday: 0.17, dewPoint: 35.8, today: { low: 30.2, high: 39.4 },
    });
  });

  test("sensors: the family's name first, switched-off ones gone, the maker's key never", () => {
    const sensors = [
      { key: "AA:BB:1", name: "CH1", temperatureC: 2, humidityPct: 84 }, { key: "AA:BB:2", name: "CH2", temperatureC: 21.2 }, { key: "AA:BB:3", batteryLow: true },
    ];
    const block = stationWeather(live({ sensors }, { choices: [{ key: "AA:BB:1", name: "Gartenhaus", shown: true }, { key: "AA:BB:2", shown: false }] }), "metric", NOW);
    expect(block.sensors.map(({ id: _id, ...s }) => s)).toEqual([{ name: "Gartenhaus", temperature: 2, humidity: 84 }, { batteryLow: true }]);
    expect(JSON.stringify(block)).not.toContain("AA:BB");
  });

  test("a quiet one says since when, and no value", () => {
    expect(stationWeather({ name: "Garten", choices: [], quiet: true, since: iso(NOW) }, "metric", NOW)).toEqual({ name: "Garten", quiet: true, quietSince: iso(NOW), sensors: [] });
    expect(stationWeather({ choices: [], quiet: true, since: null }, "metric", NOW)).toEqual({ quiet: true, sensors: [] });
  });
});

test.describe("Home Assistant", () => {
  const state = (entity_id: string, value: string, unit?: string, more: Record<string, unknown> = {}, at = NOW): HaState => ({
    entity_id, state: value, attributes: { ...(unit === undefined ? {} : { unit_of_measurement: unit }), ...more }, last_updated: iso(at),
  });
  const states = (...list: HaState[]) => new Map(list.map((s) => [s.entity_id, s]));

  test("the chosen entities in their own units, dated by the newest of those that measure the weather", () => {
    const config: HaStationConfig = {
      entities: { temperatureC: "sensor.t", windKmh: "sensor.w", pressureHpa: "sensor.p", rainTodayMm: "sensor.r", humidityPct: "sensor.gone" },
      sensors: [{ temperatureC: "sensor.shed", battery: "binary_sensor.shed" }, { humidityPct: "sensor.gh", battery: "sensor.gh_battery" }, { temperatureC: "sensor.dead" }],
    };
    expect(haReading(config, states(
      state("sensor.t", "41", "°F", { latitude: 52.5 }, NOW - 50 * MIN), state("sensor.w", "0", "m/s"), state("sensor.p", "unavailable", "hPa", {}, NOW + MIN),
      state("sensor.r", "0.0", "mm"), state("sensor.shed", "2", "°C", { friendly_name: "Schuppen" }), state("binary_sensor.shed", "on"),
      state("sensor.gh", "78", "%", {}, NOW + MIN), state("sensor.gh_battery", "0", "%"), state("sensor.dead", "unknown", "°C"),
    ), NOW)).toEqual({
      measuredAt: iso(NOW), temperatureC: 5, windKmh: 0, rainTodayMm: 0,
      sensors: [{ key: "sensor.shed", name: "Schuppen", temperatureC: 2, batteryLow: true }, { key: "sensor.gh", humidityPct: 78, batteryLow: true }],
    });
    expect(haReading(config, states(state("sensor.t", "unavailable", "°C")), NOW)).toBeNull();
  });

  const garden: HaStationConfig = {
    entities: { temperatureC: "sensor.t", humidityPct: "sensor.h", windKmh: "sensor.w", rainTodayMm: "sensor.r" }, sensors: [{ temperatureC: "sensor.living", battery: "sensor.power" }],
  };

  test("a living room that reports does not make a dead garden new", () => {
    const reading = haReading(garden, states(
      state("sensor.t", "31", "°C", {}, NOW - 72 * HOUR), state("sensor.living", "21", "°C"), state("sensor.power", "90", "%"),
    ), NOW);
    expect(reading?.measuredAt).toBe(iso(NOW - 72 * HOUR));
  });

  test("beside live values a temperature is believed for two hours, the others for a day, and no rain for as long as it is dry", () => {
    const at = (temperature: number, others: number, rain = "0") =>
      haReading(garden, states(
        state("sensor.t", "3", "°C", {}, NOW - temperature), state("sensor.h", "100", "%", {}, NOW - others), state("sensor.w", "0", "km/h"),
        state("sensor.r", rain, "mm", {}, NOW - 200 * HOUR), state("sensor.living", "21", "°C", {}, NOW - others), state("sensor.power", "90", "%", {}, NOW - 900 * HOUR),
      ), NOW);
    expect(at(2 * HOUR, 24 * HOUR)).toEqual({
      measuredAt: iso(NOW), temperatureC: 3, humidityPct: 100, windKmh: 0, rainTodayMm: 0, sensors: [{ key: "sensor.living", temperatureC: 21, batteryLow: false }],
    });
    expect(at(2 * HOUR + 1, 24 * HOUR + 1, "4.2")).toEqual({ measuredAt: iso(NOW), windKmh: 0, sensors: [{ key: "sensor.living", batteryLow: false }] });
  });

  test("a value reported again is as new as the report, and sensors date a station that has nothing else", () => {
    const steady = { ...state("sensor.t", "3", "°C", {}, NOW - 5 * HOUR), last_reported: iso(NOW - MIN) };
    expect(haReading({ entities: { temperatureC: "sensor.t" }, sensors: [] }, states(steady), NOW)).toEqual({ measuredAt: iso(NOW - MIN), temperatureC: 3, sensors: [] });
    const indoors: HaStationConfig = { entities: {}, sensors: garden.sensors };
    expect(haReading(indoors, states(state("sensor.living", "21", "°C", {}, NOW - 3 * HOUR), state("sensor.power", "90", "%")), NOW)?.measuredAt).toBe(iso(NOW - 3 * HOUR));
  });

  test("its config: entities of the right kind, each measure known, no sensor twice", () => {
    const parse = homeAssistantStation.parseConfig;
    expect(parse({ entities: { temperatureC: "sensor.t" } })).toEqual({ entities: { temperatureC: "sensor.t" }, sensors: [] });
    for (const bad of [null, {}, { entities: {} }, { entities: { temperatureC: "lock.door" } }, { entities: { temperatureC: "sensor.a/../b" } }, { entities: { mood: "sensor.t" } },
      { entities: { temperatureC: "sensor.t" }, token: "x" }, { entities: {}, sensors: [{}] }, { entities: {}, sensors: [{ temperatureC: "sensor.a" }, { temperatureC: "sensor.a" }] }])
      expect(parse(bad), JSON.stringify(bad)).toBeNull();
  });

  test("what is offered fits by kind and unit, nothing else about the house is in it", () => {
    const offered = haStationEntities([
      state("sensor.gw2000_outdoor_temperature", "3.4", "°C", { device_class: "temperature", friendly_name: "Garten Temperatur", latitude: 52.5 }),
      state("sensor.gw2000_feels_like", "0", "°C", { device_class: "temperature" }),
      state("sensor.fridge", "5", "°C", { device_class: "temperature" }),
      state("sensor.wind_gust", "31", "km/h", { device_class: "wind_speed" }),
      state("sensor.wind_speed", "14", "km/h", { device_class: "wind_speed" }),
      state("sensor.relative_pressure", "1008", "hPa", { device_class: "atmospheric_pressure" }),
      state("sensor.absolute_pressure", "990", "hPa", { device_class: "atmospheric_pressure" }),
      state("sensor.tyre", "2.4", "furlong", { device_class: "pressure" }),
      state("sensor.uv_index", "1", "UV index"),
      state("sensor.daily_rain", "4.2", "mm", { device_class: "precipitation" }),
      state("sensor.shed_battery", "90", "%", { device_class: "battery" }),
      state("device_tracker.phone", "home", undefined, { latitude: 52.5 }),
      state("lock.door", "locked"),
    ]);
    expect(offered.suggested).toEqual({
      temperatureC: "sensor.gw2000_outdoor_temperature", feelsLikeC: "sensor.gw2000_feels_like", gustKmh: "sensor.wind_gust", windKmh: "sensor.wind_speed",
      pressureHpa: "sensor.relative_pressure", uvIndex: "sensor.uv_index", rainTodayMm: "sensor.daily_rain",
    });
    expect(offered.entities.map((e) => e.id)).not.toEqual(expect.arrayContaining(["sensor.tyre"]));
    expect(offered.entities).toHaveLength(10);
    expect(offered.entities.find((e) => e.id === "sensor.fridge")).toEqual({
      id: "sensor.fridge", name: "sensor.fridge", value: "5", unit: "°C", fits: ["temperatureC", "feelsLikeC", "dewPointC"], battery: false,
    });
    expect(JSON.stringify(offered)).not.toMatch(/52\.5|latitude|lock\.|device_tracker/);
    for (const { fits } of offered.entities) for (const m of fits) expect(STATION_MEASURES).toContain(m);
  });
});

test.describe("on the screens", () => {
  test("a sensor's icon follows its name, in the app's languages", () => {
    for (const [name, place] of [
      ["Gartenhaus", "shed"], ["Gewächshaus", "greenhouse"], ["Greenhouse", "greenhouse"], ["Garten", "outdoors"], ["Wohnzimmer", "indoors"], ["Salon", "indoors"],
      ["Pool", "water"], ["温室", "greenhouse"], ["卧室", "indoors"], ["CH1", "other"], ["", "other"], [undefined, "other"],
    ] as const) {
      expect(sensorPlace(name), String(name)).toBe(place);
    }
  });

  test("the UV index by the bands of the World Health Organization", () => {
    expect([0, 2.4, 2.6, 5, 6, 7, 8, 10, 11, 14].map(uvLevel)).toEqual(["low", "low", "moderate", "moderate", "high", "high", "veryHigh", "veryHigh", "extreme", "extreme"]);
  });

  test("a screen asks every two minutes with a station, and as before without one", () => {
    expect(weatherPollMs({ updatedAt: NOW, station: {} }, NOW)).toBe(2 * MIN);
    expect(weatherPollMs({ updatedAt: NOW }, NOW)).toBe(10 * MIN);
    expect(weatherPollMs({ updatedAt: NOW - HOUR, station: {} }, NOW)).toBe(MIN);
    expect(weatherPollMs({ updatedAt: NOW, station: {}, missing: "unreachable" }, NOW), "the service may be back any moment").toBe(MIN);
    expect(weatherPollMs({ updatedAt: NOW, station: {}, missing: "no_key" }, NOW)).toBe(2 * MIN);
  });

  test("without a temperature now, today's range is the forecast's", () => {
    const day = [{ date: "2026-12-05", tempMax: 5, tempMin: 1 }];
    expect(todayRange(undefined, day, 3600, new Date(NOW))).toEqual({ high: 5, low: 1 });
    expect(todayRange(0, day, 3600, new Date(NOW))).toEqual({ high: 5, low: 0 });
  });
});
