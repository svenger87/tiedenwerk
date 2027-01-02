import type { Page } from "@playwright/test";
import type { StationInput } from "../../src/lib/weather-station/config";
import type { StationSettings, StationSettingsSensor } from "../../src/lib/weather-station/settings-answer";
import type { StationWeather } from "../../src/lib/weather-station/types";

/**
 * A family's weather on one fixed afternoon, answered in the page: Friday
 * 4 December 2026, 14:05 in Germany, with the weather service's values and,
 * as each test wants it, a station of the family's own.
 */
export const NOW = "2026-12-04T14:05:00+01:00";

const SERVICE = {
  temp: 5, feelsLike: 1, condition: "Leichter Regen", conditionMain: "Rain", conditionIcon: "10d", humidity: 88, windSpeed: 17, windDeg: 225, location: "Musterstadt",
  high: 5, low: 1, visibility: 10, sunrise: "08:41", sunset: "16:24", timezoneOffset: 3600, units: "metric", airQuality: 1, ageMs: 60_000,
};
const FORECAST = {
  location: "Musterstadt", coords: { lat: 50.1, lon: 9.1 }, timezone: 3600, units: "metric",
  hourly: [["15:00", 5, "Rain", "10d", 70], ["18:00", 3, "Rain", "10n", 60], ["21:00", 2, "Clouds", "04n", 20], ["00:00", 1, "Clouds", "04n", 10], ["03:00", 0, "Snow", "13n", 45]].map(
    ([time, temp, main, icon, chance], i) => ({ time, temp, condition: main, conditionMain: main, conditionIcon: icon, precipProbability: chance, windSpeed: 12, at: Date.parse(NOW) + 55 * 60_000 + i * 3 * 3_600_000 }),
  ),
  daily: ([["04", "Fr", 5, 1, "Rain", "10d", 80], ["05", "Sa", 5, 1, "Rain", "10d", 70], ["06", "So", 1, -3, "Snow", "13d", 45], ["07", "Mo", 2, -4, "Clouds", "02d", 10], ["08", "Di", 3, -5, "Clear", "01d", 0]] as const).map(
    ([day, dayName, tempMax, tempMin, main, conditionIcon, precipProbability]) => ({
      date: `2026-12-${day}`, dayName, tempMax, tempMin, condition: main, conditionMain: main, conditionIcon, humidity: 80, windSpeed: 12, precipProbability, rainAmount: 0, snowAmount: 0,
    }),
  ),
};

const full: StationWeather = {
  name: "Garten", quiet: false, measuredAt: NOW, ageMs: 0, temperature: 3.4, feelsLike: -0.2, dewPoint: 2.1, humidity: 91, windSpeed: 14, gustSpeed: 31, windDeg: 225,
  rainToday: 4.2, rainRate: 0.6, pressure: 1008, pressureTrend: "falling", pressureChange: -3, uvIndex: 0, today: { low: 0.8, high: 4.1 },
  sensors: [
    { id: "a", name: "Gartenhaus", temperature: 2, humidity: 84, batteryLow: false },
    { id: "b", name: "Gewächshaus", temperature: 7.6, humidity: 78, batteryLow: true },
    { id: "c", name: "Wohnzimmer", temperature: 21.2, humidity: 46, batteryLow: false },
  ],
};

/** What /api/weather answers, by what the family has. */
export const WEATHER = {
  none: SERVICE,
  full: { ...SERVICE, temp: 3, feelsLike: 0, humidity: 91, windSpeed: 14, station: full },
  small: { ...SERVICE, temp: 3, feelsLike: undefined, humidity: 93, station: { name: "Balkon", quiet: false, measuredAt: NOW, ageMs: 0, temperature: 3.1, humidity: 93, sensors: [] } },
  quiet: { ...SERVICE, station: { name: "Garten", quiet: true, quietSince: "2026-12-04T13:10:00+01:00", sensors: [] } },
  /** No key for the weather service: the station is all there is. */
  alone: { units: "metric", ageMs: 0, missing: "no_key", temp: 3, feelsLike: 0, humidity: 91, windSpeed: 14, windDeg: 225, station: full },
  /** A dry, calm day: 0 is a value. */
  dry: { ...SERVICE, temp: 0, station: { ...full, temperature: 0, rainToday: 0, rainRate: 0, gustSpeed: 0, windSpeed: 0 } },
  /** The service's copy is over an hour old, the station's values are of now. */
  oldService: { ...SERVICE, temp: 3, ageMs: 70 * 60_000, station: full },
  /** Alone, with the longest kind of name. */
  longName: { units: "metric", ageMs: 0, missing: "no_key", temp: 3, humidity: 91, station: { ...full, name: "Ecowitt GW2000A Wetterstation auf dem Balkon hinterm Haus" } },
  /** The widest values there are. */
  sunny: { ...SERVICE, temp: 31, station: { ...full, temperature: 31.4, solarWm2: 1120 } },
  imperial: {
    ...SERVICE, units: "imperial", temp: 38, feelsLike: 32, humidity: 91, windSpeed: 9,
    station: { ...full, temperature: 38.1, windSpeed: 9, gustSpeed: 19, rainToday: 0.17, pressure: 29.77, pressureChange: -0.09 },
  },
} as const;
export type Station = keyof typeof WEATHER;

export const ENTITIES = {
  entities: [
    { id: "sensor.garten_temperatur", name: "Garten Temperatur", value: "3.4", unit: "°C", fits: ["temperatureC", "feelsLikeC", "dewPointC"], battery: false },
    { id: "sensor.garten_feuchte", name: "Garten Luftfeuchte", value: "91", unit: "%", fits: ["humidityPct"], battery: false },
    { id: "sensor.garten_wind", name: "Garten Wind", value: "14", unit: "km/h", fits: ["windKmh", "gustKmh"], battery: false },
    { id: "sensor.garten_regen", name: "Garten Regen heute", value: "4.2", unit: "mm", fits: ["rainTodayMm"], battery: false },
    { id: "sensor.garten_luftdruck", name: "Garten Luftdruck relativ", value: "1008", unit: "hPa", fits: ["pressureHpa"], battery: false },
    { id: "sensor.haus_temperatur", name: "Gewächshaus Temperatur", value: "7.6", unit: "°C", fits: ["temperatureC", "feelsLikeC", "dewPointC"], battery: false },
    { id: "sensor.haus_batterie", name: "Gewächshaus Batterie", value: "12", unit: "%", fits: [], battery: true },
  ],
  suggested: {
    temperatureC: "sensor.garten_temperatur", humidityPct: "sensor.garten_feuchte", windKmh: "sensor.garten_wind", rainTodayMm: "sensor.garten_regen", pressureHpa: "sensor.garten_luftdruck",
  },
};

const SENSORS: StationSettingsSensor[] = [
  { key: "sensor.schuppen", shown: true, name: "Gartenhaus", makerName: "Schuppen Temperatur", temperature: 2, humidity: 84, batteryLow: false },
  { key: "sensor.haus_temperatur", shown: true, makerName: "Gewächshaus", temperature: 7.6, humidity: 78, batteryLow: true },
  { key: "sensor.wohnzimmer", shown: false, name: "Wohnzimmer", makerName: "Wohnzimmer Temperatur", temperature: 21.2, humidity: 46 },
];
/** As /api/weather/station has it once a station is connected. */
export const CONNECTED: NonNullable<StationSettings["station"]> = {
  driver: "home_assistant",
  config: { entities: ENTITIES.suggested, sensors: SENSORS.map((s) => ({ temperatureC: s.key })) },
  name: "Garten", stationId: null, secretsStored: false, problem: null, now: full, sensors: SENSORS,
};

/** The server of these tests: what it was asked, and what it has stored. */
export class StationStub {
  weather: Station = "none";
  station: StationSettings["station"] = null;
  /** The 400 the next save, or the sensor list, is refused with. */
  refuseSave: string | null = null;
  refuseEntities: string | null = null;
  /** The settings PIN has run out. */
  locked = false;
  hits = { weather: 0, forecast: 0, station: 0, entities: 0 };
  saved: StationInput[] = [];
  removed = 0;

  async install(page: Page) {
    await page.route(/\/api\/weather\?/, (r) => {
      this.hits.weather++;
      return r.fulfill({ json: WEATHER[this.weather] });
    });
    await page.route(/\/api\/weather\/forecast\?/, (r) => {
      this.hits.forecast++;
      return r.fulfill({ json: "missing" in WEATHER[this.weather] ? { configured: false } : FORECAST });
    });
    await page.route(/\/api\/weather\/map\?/, (r) =>
      r.fulfill({ json: { center: { lat: 50.1, lon: 9.1 }, zoom: 7, layers: { precipitation: "/x", clouds: "/x", temperature: "/x", wind: "/x", pressure: "/x" }, baseLayer: "/x", attribution: "" } }));
    await page.route(/\/api\/weather\/station\/entities/, (r) => {
      this.hits.entities++;
      return this.refuseEntities ? r.fulfill({ status: 400, json: { error: this.refuseEntities } }) : r.fulfill({ json: ENTITIES });
    });
    await page.route(/\/api\/weather\/station\?/, (r) => {
      this.hits.station++;
      const method = r.request().method();
      if (method === "PUT") {
        const input = r.request().postDataJSON() as StationInput;
        this.saved.push(input);
        if (this.locked) return r.fulfill({ status: 403, json: { error: "pin_required" } });
        if (this.refuseSave) return r.fulfill({ status: 400, json: { error: this.refuseSave } });
        this.store(input);
      }
      if (method === "DELETE") {
        this.removed++;
        this.station = null;
      }
      return r.fulfill({ json: { drivers: ["home_assistant"], station: this.station } satisfies StationSettings });
    });
  }

  private store(input: StationInput) {
    const sensors = (input.sensors ?? []).map(({ key, name, shown }) => {
      const { name: _old, ...known } = SENSORS.find((s) => s.key === key) ?? { key, temperature: 5 };
      return { ...known, shown, ...(name ? { name } : {}) };
    });
    this.station = { ...CONNECTED, config: input.config, name: input.name ?? null, sensors };
  }
}
