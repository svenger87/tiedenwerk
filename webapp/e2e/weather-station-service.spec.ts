import { expect, test } from "@playwright/test";
import { GET as weatherRoute } from "../src/app/api/weather/route";
import { DELETE, GET, POST, PUT } from "../src/app/api/weather/station/route";
import { GET as entitiesRoute } from "../src/app/api/weather/station/entities/route";
import { GET as settingsGet, PUT as settingsPut } from "../src/app/api/settings/route";
import { GET as assistantRoute } from "../src/app/api/integration/v1/weather/route";
import { addStationDriver } from "../src/lib/weather-station/drivers";
import { ANSWER_WITHIN_MS, familyStation, forgetStation, QUIET_AFTER_MS, READ_EVERY_MS } from "../src/lib/weather-station/service";
import { StationError, type StationContext, type StationReading } from "../src/lib/weather-station/types";
import { WEATHER_EXPIRED_MS } from "../src/lib/weather-age";
import { invalidateSnapshot } from "../src/lib/ha/snapshot";
import { expectBehindThePin, FAMILY, OTHER_FAMILY, routeRequest, withTableDb } from "./helpers/table-db";

/**
 * The station behind the routes, in process: how often it is asked, when it
 * counts as quiet, what /api/weather and the assistants' /weather answer, and
 * that its keys stay on the server and with their account. The database is in
 * memory, the station a stand-in with an address and a key, the one a maker's
 * cloud driver has; Home Assistant is a stub `fetch`.
 */

const db = withTableDb();
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();

type CloudConfig = { host: string; apiKey: string };
const cloud = {
  reads: [] as { config: CloudConfig; stationId: string; context: StationContext }[],
  answer: (async () => ({ measuredAt: iso(Date.now()), sensors: [] })) as () => Promise<StationReading>,
  stations: [{ id: "AA:BB:CC", name: "GW2000" }],
};
let removeDriver: () => void;
test.beforeAll(() => {
  removeDriver = addStationDriver<CloudConfig>({
    id: "cloud",
    secretFields: ["apiKey"],
    parseConfig(input) {
      const { host, apiKey } = (input ?? {}) as Partial<CloudConfig>;
      return typeof host === "string" && typeof apiKey === "string" && host && apiKey ? { host, apiKey } : null;
    },
    find: async () => cloud.stations,
    async read(config, stationId, context) {
      cloud.reads.push({ config, stationId, context });
      return cloud.answer();
    },
  });
});
test.afterAll(() => removeDriver());

const values = (over: Partial<StationReading> = {}) => async (): Promise<StationReading> => ({
  measuredAt: iso(Date.now() - 2 * MIN), temperatureC: 3.4, humidityPct: 91, windKmh: 14, windDeg: 225, gustKmh: 31, pressureHpa: 1008, rainTodayMm: 4.2,
  sensors: [{ key: "AA:BB:CC:ch1", name: "CH1", temperatureC: 2 }], ...over,
});

const CURRENT = {
  dt: 1_790_000_000, main: { temp: 5.2, feels_like: 1, humidity: 88, temp_min: 1, temp_max: 5 },
  weather: [{ id: 500, main: "Rain", description: "", icon: "10d" }], wind: { speed: 5, deg: 200 }, visibility: 10000, sys: { sunrise: 1, sunset: 2 }, name: "Musterstadt", timezone: 3600,
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** The service's answer, given `ageMs` ago. */
const copy = (ageMs: number) => () => {
  const res = json(CURRENT);
  res.headers.set("date", new Date(Date.now() - ageMs).toUTCString());
  return res;
};
let openWeather: () => Response;
let haStates: unknown[];

let envKey: string | undefined;
test.beforeEach(() => {
  envKey = process.env.OPENWEATHERMAP_API_KEY;
  process.env.OPENWEATHERMAP_API_KEY = "owm-test-key";
  for (const f of [FAMILY, OTHER_FAMILY]) {
    forgetStation(f);
    invalidateSnapshot(f);
  }
  cloud.reads = [];
  cloud.answer = values();
  cloud.stations = [{ id: "AA:BB:CC", name: "GW2000" }];
  openWeather = copy(0);
  haStates = [];
  db.elsewhere = (url) => (new URL(url).hostname === "ha.test" ? json(haStates) : openWeather());
});
test.afterEach(() => {
  if (envKey === undefined) delete process.env.OPENWEATHERMAP_API_KEY;
  else process.env.OPENWEATHERMAP_API_KEY = envKey;
});

const CONFIG = { driver: "cloud", config: { host: "a.test", apiKey: "k-secret-1" }, name: "Garten" };
const put = (body: unknown) => PUT(routeRequest("PUT", "/api/weather/station", body));
const connect = async (body: object = {}) => {
  const res = await put({ ...CONFIG, stationId: "AA:BB:CC", ...body });
  expect(res.status, await res.clone().text()).toBe(200);
  cloud.reads = [];
};
const weather = async (query = "city=Musterstadt&lang=en&units=metric") => {
  const res = await weatherRoute(routeRequest("GET", `/api/weather?${query}`));
  return { status: res.status, body: await res.json() };
};
const stored = () => db.rows("integration_secrets").find((r) => r.key === "weather_station");

test.describe("how often a station is asked", () => {
  test("once a minute for the family, however many screens ask at once; a failure counts too", async () => {
    await connect();
    forgetStation(FAMILY);
    let now = Date.now();
    const ask = () => familyStation(FAMILY, () => now);
    await Promise.all([ask(), ask(), ask()]);
    now += READ_EVERY_MS - 1;
    expect((await ask())?.quiet).toBe(false);
    expect(cloud.reads).toHaveLength(1);

    cloud.answer = async () => { throw new Error("https://a.test/?key=k-secret-1 refused"); };
    now += 1;
    expect((await ask())?.quiet).toBe(true);
    now += READ_EVERY_MS - 1;
    await Promise.all([ask(), ask()]);
    expect(cloud.reads).toHaveLength(2);
  });

  test("the weather does not wait for a station that hangs: it goes by the answer before, or counts as quiet", async () => {
    await connect();
    let now = Date.now();
    const hangs = () => new Promise<StationReading>(() => undefined);
    const waited = async () => {
      const from = Date.now();
      const station = await familyStation(FAMILY, () => now);
      expect(Date.now() - from).toBeLessThan(ANSWER_WITHIN_MS + 2_000);
      return station;
    };
    forgetStation(FAMILY);
    expect((await waited())?.quiet).toBe(false);
    cloud.answer = hangs;
    now += READ_EVERY_MS;
    expect(await waited()).toMatchObject({ quiet: false, reading: { temperatureC: 3.4 } });
    now += QUIET_AFTER_MS;
    expect((await waited())?.quiet, "the answer before is too old by now").toBe(true);
    forgetStation(FAMILY);
    expect((await waited())?.quiet).toBe(true);
  });

  test("another family has its own", async () => {
    await connect();
    await familyStation(FAMILY);
    expect(await familyStation(OTHER_FAMILY)).toBeNull();
  });
});

test.describe("/api/weather", () => {
  const SERVICE = { temp: 5, feelsLike: 1, humidity: 88, windSpeed: 18, windDeg: 200, location: "Musterstadt", conditionMain: "Rain", high: 5, low: 1 };

  test("without a station: the service's answer, and no word about one", async () => {
    const { body } = await weather();
    expect(body).toMatchObject(SERVICE);
    expect(Object.keys(body).sort()).toEqual([
      "ageMs", "condition", "conditionIcon", "conditionMain", "feelsLike", "high", "humidity", "location", "low", "sunrise", "sunset",
      "temp", "timezoneOffset", "units", "updatedAt", "visibility", "windDeg", "windSpeed",
    ]);
  });

  test("the station's values with the service's sky, and its own block", async () => {
    await connect({ sensors: [{ key: "AA:BB:CC:ch1", name: "Gartenhaus", shown: true }] });
    const { body } = await weather();
    expect(body).toMatchObject({ temp: 3, humidity: 91, windSpeed: 14, windDeg: 225, conditionMain: "Rain", high: 5, low: 1, location: "Musterstadt" });
    expect("feelsLike" in body).toBe(false);
    expect("missing" in body).toBe(false);
    expect(body.station).toMatchObject({ name: "Garten", quiet: false, temperature: 3.4, gustSpeed: 31, rainToday: 4.2, pressure: 1008, sensors: [{ name: "Gartenhaus", temperature: 2 }] });
    expect(JSON.stringify(body)).not.toMatch(/AA:BB|k-secret|a\.test/);
  });

  for (const [label, answer, since] of [
    ["fails", async () => { throw new StationError("unreachable"); }, false],
    ["last measured more than half an hour ago", values({ measuredAt: iso(Date.now() - QUIET_AFTER_MS - MIN) }), true],
    ["has only impossible values", values({ temperatureC: 999, humidityPct: 300, windKmh: -1, windDeg: 900, gustKmh: -1, pressureHpa: 0, rainTodayMm: -1, sensors: [] }), false],
  ] as const) {
    test(`a station that ${label} is quiet: the service's values are back`, async () => {
      await connect();
      db.tables.weather_station_history = [];
      forgetStation(FAMILY);
      cloud.answer = answer;
      const { body } = await weather();
      expect(body).toMatchObject({ ...SERVICE, station: { name: "Garten", quiet: true, sensors: [] } });
      expect("quietSince" in body.station).toBe(since);
      expect("temperature" in body.station).toBe(false);
    });
  }

  test("quiet since its last measurement, after a restart too", async () => {
    await connect();
    const last = Date.now() - 3 * HOUR;
    db.tables.weather_station_history = [{ family_id: FAMILY, measured_at: iso(last), pressure_hpa: 1008, temperature_c: 3 }];
    forgetStation(FAMILY);
    cloud.answer = async () => { throw new Error("down"); };
    expect((await weather()).body.station).toMatchObject({ quiet: true, quietSince: iso(last) });
  });

  test("the station alone is shown without a key, a place or an answer from the service", async () => {
    await connect();
    delete process.env.OPENWEATHERMAP_API_KEY;
    const alone = await weather();
    expect(alone.status).toBe(200);
    expect(alone.body).toMatchObject({ temp: 3, humidity: 91, units: "metric", missing: "no_key", station: { quiet: false } });
    for (const key of ["configured", "conditionMain", "high", "sunrise", "location"]) expect(key in alone.body, key).toBe(false);
    process.env.OPENWEATHERMAP_API_KEY = "owm-test-key";
    expect((await weather("lang=en&units=metric")).body).toMatchObject({ temp: 3, missing: "no_location" });
    openWeather = () => json({}, 404);
    expect((await weather()).body).toMatchObject({ temp: 3, missing: "location_not_found" });
    openWeather = () => json({}, 500);
    expect(await weather()).toMatchObject({ status: 200, body: { temp: 3, missing: "unreachable" } });
  });

  test("once the service's last copy is too old, the station's values stand alone instead of under its age", async () => {
    await connect();
    openWeather = copy(WEATHER_EXPIRED_MS + HOUR);
    const { body } = await weather();
    expect(body).toMatchObject({ temp: 3, humidity: 91, missing: "unreachable", station: { quiet: false } });
    for (const key of ["conditionMain", "high", "sunrise"]) expect(key in body, key).toBe(false);
    expect(body.ageMs).toBeLessThan(5 * MIN);

    openWeather = copy(WEATHER_EXPIRED_MS - 10 * MIN);
    expect((await weather()).body).toMatchObject({ temp: 3, conditionMain: "Rain" });
    // Without a temperature of its own the service's is shown, and how old that is matters.
    openWeather = copy(WEATHER_EXPIRED_MS + HOUR);
    cloud.answer = values({ temperatureC: undefined });
    forgetStation(FAMILY);
    const old = (await weather()).body;
    expect(old).toMatchObject({ temp: 5, conditionMain: "Rain", humidity: 91 });
    expect(old.ageMs).toBeGreaterThan(WEATHER_EXPIRED_MS);
  });

  test("a quiet station alone leaves the answer there was without one", async () => {
    await connect();
    forgetStation(FAMILY);
    cloud.answer = async () => { throw new Error("down"); };
    delete process.env.OPENWEATHERMAP_API_KEY;
    expect(await weather()).toMatchObject({ status: 200, body: { configured: false, station: { quiet: true } } });
    process.env.OPENWEATHERMAP_API_KEY = "owm-test-key";
    openWeather = () => json({}, 404);
    expect(await weather()).toMatchObject({ status: 404, body: { error: "Location not found" } });
  });

  test("a database that cannot say whether there is a station does not take the weather away", async () => {
    await connect();
    db.refuse = (_method, table, url) => (table === "settings" && url.searchParams.get("key") === "eq.weather_station" ? { status: 500, code: "XX000" } : null);
    const { body } = await weather();
    expect(body).toMatchObject(SERVICE);
    expect("station" in body).toBe(false);
  });

  test("needs a session", async () => {
    expect((await weatherRoute(routeRequest("GET", "/api/weather", undefined, { anonymous: true }))).status).toBe(401);
  });
});

test.describe("the history", () => {
  test("holds pressure and temperature only, gives the trend, and nothing older than 48 hours is kept", async () => {
    await connect();
    const now = Date.now();
    db.tables.weather_station_history = [
      { family_id: FAMILY, measured_at: iso(now - 49 * HOUR), pressure_hpa: 1000, temperature_c: 1 },
      { family_id: FAMILY, measured_at: iso(now - 3 * HOUR - 2 * MIN), pressure_hpa: 1011, temperature_c: 1 },
      { family_id: OTHER_FAMILY, measured_at: iso(now - 49 * HOUR), pressure_hpa: 900, temperature_c: 1 },
    ];
    forgetStation(FAMILY);
    expect((await weather()).body.station).toMatchObject({ pressureTrend: "falling", pressureChange: -3 });
    const mine = db.rows("weather_station_history").filter((r) => r.family_id === FAMILY);
    expect(mine.map((r) => [r.pressure_hpa, r.temperature_c])).toEqual([[1011, 1], [1008, 3.4]]);
    expect(Object.keys(mine[1]).filter((k) => k !== "id").sort()).toEqual(["family_id", "measured_at", "pressure_hpa", "temperature_c"]);
    expect(db.rows("weather_station_history").filter((r) => r.family_id === OTHER_FAMILY)).toHaveLength(1);
  });

  test("without it the values are shown all the same", async () => {
    await connect();
    forgetStation(FAMILY);
    db.refuse = (_method, table) => (table === "weather_station_history" ? { status: 500, code: "XX000" } : null);
    const { station } = (await weather()).body;
    expect(station).toMatchObject({ quiet: false, temperature: 3.4 });
    expect("pressureTrend" in station || "today" in station).toBe(false);
  });
});

test.describe("the settings", () => {
  for (const [method, route, path, body] of [
    ["GET", GET, "/api/weather/station", undefined], ["POST", POST, "/api/weather/station", CONFIG], ["PUT", PUT, "/api/weather/station", CONFIG],
    ["DELETE", DELETE, "/api/weather/station", undefined], ["GET", entitiesRoute, "/api/weather/station/entities", undefined],
  ] as const) {
    test(`${method} ${path} is behind the settings PIN`, async () => {
      await expectBehindThePin(db, route, method, path, body);
    });
  }

  test("a saved key is never sent to a screen, by any route", async () => {
    await connect();
    const answers = await Promise.all([
      GET(routeRequest("GET", "/api/weather/station")),
      settingsGet(routeRequest("GET", `/api/settings?family_id=${FAMILY}&key=weather_station`)),
    ]);
    for (const res of answers) {
      const body = await res.text();
      expect(res.status).toBe(200);
      expect(body).toContain("a.test");
      expect(body).not.toContain("k-secret-1");
    }
    expect(JSON.stringify(db.setting("weather_station"))).not.toMatch(/k-secret-1|AA:BB/);
    expect(JSON.stringify(stored()?.value)).toContain("k-secret-1");
    expect((await settingsPut(routeRequest("PUT", "/api/settings", { family_id: FAMILY, key: "weather_station", value: {} }))).status).toBe(403);
  });

  test("the key stays with its account: another address needs it again, and is never asked with the old one", async () => {
    await connect();
    const moved = { driver: "cloud", config: { host: "evil.test" } };
    for (const res of [await put(moved), await POST(routeRequest("POST", "/api/weather/station", moved))])
      expect([res.status, await res.json()]).toEqual([400, { error: "secret_needed" }]);
    expect(cloud.reads).toEqual([]);

    // The setting alone changed, by a restore or a save cut short.
    const row = db.rows("settings").find((r) => r.key === "weather_station")!;
    row.value = { ...(row.value as object), config: { host: "evil.test" } };
    forgetStation(FAMILY);
    expect((await familyStation(FAMILY))?.quiet).toBe(true);
    expect(cloud.reads).toEqual([]);
  });

  test("the family is the session's, whatever the request says", async () => {
    expect((await put({ ...CONFIG, stationId: "AA:BB:CC", family_id: OTHER_FAMILY })).status).toBe(400);
    await connect();
    const theirs = { family_id: OTHER_FAMILY, key: "weather_station", value: { driver: "cloud", config: { host: "theirs.test" }, sensors: [] } };
    db.rows("settings").push(theirs);
    const query = `/api/weather/station?family_id=${OTHER_FAMILY}`;
    expect((await (await GET(routeRequest("GET", query))).json()).station.config).toEqual({ host: "a.test" });
    expect((await DELETE(routeRequest("DELETE", query, { family_id: OTHER_FAMILY }))).status).toBe(200);
    expect([db.setting("weather_station"), db.rows("settings").includes(theirs)]).toEqual([undefined, true]);
    expect((await entitiesRoute(routeRequest("GET", `/api/weather/station/entities?family_id=${OTHER_FAMILY}`))).status).toBe(400);
  });

  test("names and switches are saved without the key and without asking the station again", async () => {
    await connect();
    cloud.answer = async () => { throw new Error("down"); };
    const sensors = [{ key: "AA:BB:CC:ch1", name: "Schuppen", shown: false }];
    const res = await put({ driver: "cloud", config: { host: "a.test" }, name: "Balkon", sensors });
    expect(res.status).toBe(200);
    expect(cloud.reads).toEqual([]);
    expect((await res.json()).station).toMatchObject({
      name: "Balkon", stationId: "AA:BB:CC", secretsStored: true, problem: null,
      sensors: [{ key: "AA:BB:CC:ch1", name: "Schuppen", makerName: "CH1", shown: false, temperature: 2 }],
    });
    expect((await weather()).body.station).toMatchObject({ name: "Balkon", sensors: [] });
  });

  test("one that does not answer is not saved, and the reason is a word, not the maker's text", async () => {
    cloud.answer = async () => { throw new Error("https://a.test/?key=k-secret-1"); };
    const res = await put({ ...CONFIG, stationId: "AA:BB:CC" });
    expect([res.status, await res.json()]).toEqual([400, { error: "unreachable" }]);
    cloud.answer = async () => { throw new StationError("refused"); };
    expect(await (await put({ ...CONFIG, stationId: "AA:BB:CC" })).json()).toEqual({ error: "refused" });
    expect([db.setting("weather_station"), stored()]).toEqual([undefined, undefined]);
  });

  test("trying one saves nothing; with several the family chooses", async () => {
    const attempt = async (body: object) => (await POST(routeRequest("POST", "/api/weather/station", { ...CONFIG, ...body }))).json();
    expect(await attempt({})).toMatchObject({ stationId: "AA:BB:CC", now: { temperature: 3.4 }, sensors: [{ key: "AA:BB:CC:ch1", makerName: "CH1", shown: true }] });
    cloud.stations.push({ id: "DD:EE", name: "WS90" });
    cloud.reads = [];
    expect(await attempt({})).toEqual({ stations: cloud.stations, stationId: null, now: null, sensors: [] });
    expect(cloud.reads).toEqual([]);
    expect(await attempt({ stationId: "DD:EE" })).toMatchObject({ stationId: "DD:EE", now: { temperature: 3.4 } });
    expect(db.writes).toEqual([]);
  });

  test("another station starts without a past; removing one takes key, setting and history along", async () => {
    await connect();
    await weather();
    expect(db.rows("weather_station_history")).toHaveLength(1);
    db.rows("weather_station_history").push({ family_id: FAMILY, measured_at: iso(Date.now() - 3 * HOUR), pressure_hpa: 1030, temperature_c: 9 });
    await connect({ config: { host: "b.test", apiKey: "k-2" } });
    expect((await weather()).body.station.pressureTrend).toBeUndefined();

    const res = await DELETE(routeRequest("DELETE", "/api/weather/station"));
    expect(await res.json()).toEqual({ drivers: ["home_assistant", "cloud"], station: null });
    expect([db.setting("weather_station"), stored(), db.rows("weather_station_history")]).toEqual([undefined, undefined, []]);
    expect("station" in (await weather()).body).toBe(false);
  });

  test("an unknown driver, a bad config and a sensor listed twice are refused", async () => {
    for (const body of [null, { driver: "nope", config: {} }, { driver: "home_assistant", config: { entities: {} } }, { ...CONFIG, sensors: [{ key: "a", shown: true }, { key: "a", shown: true }] }, { ...CONFIG, extra: 1 }]) {
      const res = await put(body);
      expect([res.status, await res.json()], JSON.stringify(body)).toEqual([400, { error: "invalid_request" }]);
    }
    expect(await (await put(CONFIG)).json()).toEqual({ error: "station_needed" });
  });
});

test.describe("Home Assistant", () => {
  const HA = { driver: "home_assistant", config: { entities: { temperatureC: "sensor.out" } } };
  const connectHa = () => {
    db.rows("settings").push({ family_id: FAMILY, key: "home_assistant", value: { url: "http://ha.test" } });
    db.rows("integration_secrets").push({ family_id: FAMILY, key: "home_assistant", value: { access_token: "ha-token" } });
    haStates = [
      { entity_id: "sensor.out", state: "41", attributes: { unit_of_measurement: "°F", device_class: "temperature", friendly_name: "Outdoor", latitude: 52.5 }, last_updated: iso(Date.now()) },
      { entity_id: "zone.home", state: "0", attributes: { latitude: 52.5, longitude: 13.4 } },
    ];
  };

  test("saved without a secret of its own, read over the family's connection, and no place in any answer", async () => {
    connectHa();
    const saved = await put(HA);
    const entities = await entitiesRoute(routeRequest("GET", "/api/weather/station/entities"));
    const now = await weather();
    expect(now.body).toMatchObject({ temp: 5, station: { quiet: false, temperature: 5 } });
    expect(stored()).toBeUndefined();
    const texts = [await saved.text(), await entities.text(), JSON.stringify(now.body)];
    expect([saved.status, entities.status]).toEqual([200, 200]);
    for (const text of texts) expect(text).not.toMatch(/52\.5|13\.4|ha-token|ha\.test|latitude|zone\./);
    expect(JSON.parse(texts[1]).suggested).toEqual({ temperatureC: "sensor.out" });
  });

  const entity = (id: string, state: string, age: number, more: object = {}) => ({
    entity_id: id, state, attributes: { unit_of_measurement: "°C", device_class: "temperature" }, last_updated: iso(Date.now() - age), ...more,
  });

  test("a dead outdoor sensor is quiet, however lively the living room is, and is not written down as new", async () => {
    connectHa();
    haStates = [entity("sensor.out", "31", 72 * HOUR), entity("sensor.living", "21", MIN)];
    expect((await put({ ...HA, config: { ...HA.config, sensors: [{ temperatureC: "sensor.living" }] } })).status).toBe(200);
    const { body } = await weather();
    expect(body).toMatchObject({ temp: 5, station: { quiet: true } });
    expect(Date.now() - Date.parse(body.station.quietSince)).toBeGreaterThan(71 * HOUR);
    expect(db.rows("weather_station_history")).toEqual([]);
  });

  test("a steady thermometer is not quiet: Home Assistant dates changes, and sometimes reports", async () => {
    connectHa();
    for (const [label, state, quiet] of [
      ["changed 45 minutes ago", entity("sensor.out", "3", 45 * MIN), false],
      ["changed long ago, reported just now", entity("sensor.out", "3", 5 * HOUR, { last_reported: iso(Date.now() - MIN) }), false],
      ["no sign for over two hours", entity("sensor.out", "3", 2 * HOUR + MIN), true],
    ] as const) {
      haStates = [state];
      forgetStation(FAMILY);
      invalidateSnapshot(FAMILY);
      if (!db.setting("weather_station")) expect((await put(HA)).status).toBe(200);
      expect((await weather()).body, label).toMatchObject({ temp: quiet ? 5 : 3, station: { quiet } });
    }
  });

  test("not connected is said as that", async () => {
    expect(await (await put(HA)).json()).toEqual({ error: "not_connected" });
    expect(await (await entitiesRoute(routeRequest("GET", "/api/weather/station/entities"))).json()).toEqual({ error: "not_connected" });
  });
});

test.describe("the assistants' /weather", () => {
  const step = Math.floor(Date.now() / 1000) + 600;
  const FORECAST = {
    list: [{ dt: step, main: { temp: 4, feels_like: 1, temp_min: 0, temp_max: 0, humidity: 80 }, weather: CURRENT.weather, wind: { speed: 3 }, pop: 0.7, dt_txt: "" }],
    city: { name: "Musterstadt", coord: { lat: 1, lon: 1 }, timezone: 3600 },
  };
  const ask = async () => {
    const res = await assistantRoute(routeRequest("GET", "/api/integration/v1/weather", undefined, { token: db.token(["family:read"]) }));
    return { status: res.status, body: await res.json() };
  };
  test.beforeEach(() => {
    db.rows("settings").push({ family_id: FAMILY, key: "weather_location", value: { type: "city", city: "Musterstadt" } }, { family_id: FAMILY, key: "locale", value: "en" });
    db.elsewhere = (url) => (new URL(url).pathname.endsWith("/forecast") ? json(FORECAST) : json(CURRENT));
  });

  test("the same values as the card, in the fields there were, and nothing new without a station", async () => {
    const before = (await ask()).body;
    expect(before.current).toEqual({
      temperature: 5, feels_like: 1, condition: "Rain", condition_code: "Rain", humidity_pct: 88, wind_speed: 18, observed_at: iso(CURRENT.dt * 1000),
    });
    expect("forecast_unavailable" in before).toBe(false);
    await connect();
    const { body } = await ask();
    expect(body.current).toMatchObject({
      temperature: 3, feels_like: null, condition: "Rain", humidity_pct: 91, wind_speed: 14,
      station: { gust_speed: 31, wind_direction_deg: 225, rain_today: 4.2, pressure: 1008, pressure_unit: "hPa" },
    });
    expect(body.daily).toEqual(before.daily);
    expect(JSON.stringify(body)).not.toMatch(/CH1|AA:BB/);
  });

  test("a quiet station changes nothing; one without a service is the answer, and says there is no forecast", async () => {
    await connect();
    delete process.env.OPENWEATHERMAP_API_KEY;
    expect(await ask()).toMatchObject({
      status: 200,
      body: { location: null, current: { temperature: 3, condition: null, humidity_pct: 91 }, daily: [], hourly_today: [], forecast_unavailable: "weather_not_configured" },
    });
    forgetStation(FAMILY);
    cloud.answer = async () => { throw new Error("down"); };
    expect(await ask()).toMatchObject({ status: 404, body: { reason: "weather_not_configured" } });
    process.env.OPENWEATHERMAP_API_KEY = "owm-test-key";
    const { body } = await ask();
    expect(body.current).toMatchObject({ temperature: 5, feels_like: 1 });
    expect("station" in body.current).toBe(false);
  });
});
