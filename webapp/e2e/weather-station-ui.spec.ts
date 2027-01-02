import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { postJoin } from "./session";
import { createOwnFamily, deleteOwnFamilies, type OwnFamily } from "./helpers/own-family";
import { psql, psqlRow, sqlText } from "./helpers/assistant-connect";
import { CONNECTED, NOW, StationStub } from "./helpers/weather-station-page";

/**
 * A family's own weather station on the screens: the Weather card, the
 * dialog behind it, the box of a designed Home, the idle screen, and where it
 * is set up. The weather and the station are answered in the page
 * (helpers/weather-station-page.ts), on a fixed afternoon, for a family of
 * the spec's own. STATION_SHOTS names a folder for pictures.
 */
test.skip(!process.env.FAMILY_CODE, "needs FAMILY_CODE and a running stack");
test.describe.configure({ mode: "default" });
// The PWA service worker answers fetches before page.route sees them.
test.use({ serviceWorkers: "block", timezoneId: "Europe/Berlin", locale: "de-DE" });
test.beforeEach(() => test.setTimeout(180_000));

const BASE = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
const SHOTS = process.env.STATION_SHOTS;
let prefix = "";
let family: OwnFamily;
const screens: Record<"phone" | "wall" | "idle", { cookies: Awaited<ReturnType<BrowserContext["cookies"]>>; store: string }> = {} as never;

/** The weather in a large box, a low wide one and the smallest the editor offers. */
const BOXES = [
  { id: "large", widget: "weather", x: 0, y: 0, w: 24, h: 16, text: "M" },
  { id: "low", widget: "weather", x: 24, y: 0, w: 24, h: 7, text: "M" },
  { id: "tiny", widget: "weather", x: 24, y: 8, w: 10, h: 6, text: "S" },
];

/** A setting of the spec's family. */
const store = (key: string, value: unknown) =>
  psql(`INSERT INTO settings (family_id, key, value) VALUES (${sqlText(family.id)}, '${key}', ${sqlText(JSON.stringify(value))}::jsonb)
    ON CONFLICT (family_id, key) DO UPDATE SET value = excluded.value`);

test.beforeAll(async ({ playwright }, { project }) => {
  prefix = `e2e-weather-station-${project.name}-`;
  family = createOwnFamily(prefix);
  const f = sqlText(family.id);
  store("weather_location", { type: "coordinates", lat: 50.1, lon: 9.1 });
  store("photo_source", { source: "upload" });
  const layout = psqlRow(`INSERT INTO layouts (family_id, name, width, height, grid, home) VALUES (${f}, '${prefix}wall', 1080, 1920, 48, ${sqlText(JSON.stringify(BOXES))}::jsonb) RETURNING id`);
  for (const name of ["phone", "wall", "idle"] as const) {
    const api = await playwright.request.newContext({ baseURL: BASE });
    const res = await postJoin(api, { joinCode: family.joinCode, hardwareId: `${prefix}${name}`, deviceName: `${prefix}${name}` });
    expect(res.ok(), await res.text()).toBe(true);
    const body = (await res.json()) as { family: unknown; device: { id: string } };
    const kiosk = name !== "phone";
    if (kiosk) psql(`UPDATE devices SET is_kiosk = true, layout_id = ${name === "wall" ? sqlText(layout) : "NULL"} WHERE id = ${sqlText(body.device.id)}`);
    screens[name] = {
      cookies: (await api.storageState()).cookies,
      store: encodeURIComponent(JSON.stringify({ state: { family: body.family, device: { ...body.device, is_kiosk: kiosk } }, version: 0 })),
    };
    await api.dispose();
  }
});
test.afterAll(() => {
  if (prefix) deleteOwnFamilies(prefix);
});

interface Look {
  width?: number;
  height?: number;
  dark?: boolean;
  /** "wall" has the designed Home, "idle" goes idle after two seconds. */
  screen?: keyof typeof screens;
}

async function open(context: BrowserContext, stub: StationStub, path: string, { width = 1280, height = 900, dark = false, screen = "phone" }: Look = {}): Promise<Page> {
  await context.addCookies([
    ...screens[screen].cookies,
    { name: "tiedenwerk-family", url: BASE, value: screens[screen].store },
    { name: "NEXT_LOCALE", value: "de", url: BASE },
  ]);
  const page = await context.newPage();
  await page.setViewportSize({ width, height });
  const idle = screen === "idle";
  // The idle screen waits for time to pass; everything else stands still at 14:05.
  if (!idle) await page.clock.setFixedTime(new Date(NOW));
  await stub.install(page);
  store("screensaver", { screensaverTimeout: idle ? 2 : 0, showNews: false, showForecast: false, weatherEffects: false });
  store("weather_units", stub.weather === "imperial" ? "imperial" : "metric");
  await page.addInitScript((theme) => {
    localStorage.setItem("theme", theme);
    localStorage.setItem("tiedenwerk_motion", "off");
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "nextjs-portal{display:none!important}";
      document.head.appendChild(style);
    });
  }, dark ? "dark" : "light");
  await page.goto(path, { waitUntil: "domcontentloaded" });
  return page;
}

const card = (page: Page) => page.locator("[role=button]", { has: page.locator("h3", { hasText: /^Wetter$/ }) });
const strip = (page: Page) => page.getByTestId("weather-station-strip");

async function home(context: BrowserContext, stub: StationStub, look?: Look) {
  const page = await open(context, stub, "/", look);
  await expect(card(page)).toBeVisible({ timeout: 90_000 });
  await expect.poll(() => stub.hits.weather, "the weather was answered here").toBeGreaterThan(0);
  return page;
}

/** What sticks out of `box` sideways, or is cut off inside it. */
const outside = (box: Locator) =>
  box.evaluate((el) => {
    const edge = el.getBoundingClientRect();
    return [...el.querySelectorAll<HTMLElement>("*")]
      .filter((child) => {
        const r = child.getBoundingClientRect();
        if (r.width <= 1 || child.closest(".sr-only")) return false;
        return r.right > edge.right + 0.5 || r.left < edge.left - 0.5;
      })
      .map((child) => `${child.tagName} ${child.textContent?.slice(0, 30)}`);
  });

for (const [label, width, height] of [["a phone", 390, 844], ["a laptop", 1280, 900]] as const) {
  test(`on ${label} the card shows what the station measures, and the rest from the service`, async ({ context }) => {
    const stub = new StationStub();
    stub.weather = "full";
    const page = await home(context, stub, { width, height });
    await expect(card(page)).toContainText("3,4°");
    await expect(card(page)).toContainText("Garten");
    await expect(card(page)).not.toContainText("Musterstadt");
    await expect(card(page)).toContainText("Leichter Regen");
    await expect(card(page).getByText("Sa", { exact: true })).toBeVisible();
    await expect(strip(page)).toContainText("Regen heute4,2 mm");
    await expect(strip(page)).toContainText("Böen31 km/h");
    await expect(strip(page)).toContainText("Luftdruck1008 hPafällt");
    expect(await outside(card(page))).toEqual([]);
    const labels = await strip(page).locator("p > span.truncate").evaluateAll((all) => all.map((l) => l.scrollWidth - l.clientWidth));
    expect(labels, "no label is cut off").toEqual([0, 0, 0]);
  });
}

test("in imperial units the three extra values still fit a phone", async ({ context }) => {
  const stub = new StationStub();
  stub.weather = "imperial";
  const page = await home(context, stub, { width: 360, height: 780 });
  await expect(strip(page)).toContainText("29,77 inHg");
  await expect(strip(page)).toContainText("0,17 in");
  const cells = await strip(page).locator("> div > p:last-child").evaluateAll((all) => all.map((p) => p.scrollWidth - p.clientWidth));
  expect(cells).toEqual([0, 0, 0]);
});

test("on a dry, calm day the zeros are shown", async ({ context }) => {
  const stub = new StationStub();
  stub.weather = "dry";
  const page = await home(context, stub);
  await expect(card(page)).toContainText("0,0°");
  await expect(strip(page)).toContainText("Regen heute0 mm");
  await expect(strip(page)).toContainText("Böen0 km/h");
});

test("a small station has no extra row, a quiet one is named, and without one nothing is different", async ({ context }) => {
  const stub = new StationStub();
  stub.weather = "small";
  const page = await home(context, stub);
  await expect(card(page)).toContainText("3,1°");
  await expect(card(page)).toContainText("Balkon");
  await expect(card(page)).not.toContainText("Gefühlt");
  await expect(strip(page)).toHaveCount(0);

  stub.weather = "quiet";
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("weather-station-quiet")).toHaveText("„Garten“ meldet seit 13:10 nichts. Werte vom Wetterdienst.", { timeout: 60_000 });
  await expect(card(page).getByText("5°", { exact: true }).first()).toBeVisible();
  await expect(card(page)).toContainText("Musterstadt");
  await expect(strip(page)).toHaveCount(0);

  stub.weather = "none";
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(card(page)).toContainText("Musterstadt", { timeout: 60_000 });
  await expect(card(page).locator("svg.lucide-radio-tower")).toHaveCount(0);
  await expect(page.getByTestId("weather-station-quiet")).toHaveCount(0);
  await expect(strip(page)).toHaveCount(0);
});

test("a station works without the weather service: no prompt to set one up, no made-up sky", async ({ context }) => {
  const stub = new StationStub();
  stub.weather = "alone";
  const page = await home(context, stub);
  await expect(card(page)).toContainText("3,4°");
  await expect(strip(page)).toBeVisible();
  await expect(page.getByText("Wetter nicht eingerichtet")).toHaveCount(0);
  await expect(card(page)).not.toContainText("undefined");
  await card(page).click();
  await expect(page.getByTestId("weather-station-details")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("dialog")).not.toContainText("Wetterkarte");
  await expect(page.getByRole("dialog")).not.toContainText(/undefined|NaN/);
});

test("the dialog lists everything the station measures, with its sensors and low batteries", async ({ context }) => {
  const stub = new StationStub();
  stub.weather = "full";
  const page = await home(context, stub, { width: 390, height: 844 });
  await card(page).click();
  const details = page.getByTestId("weather-station-details");
  await expect(details).toBeVisible({ timeout: 30_000 });
  for (const text of ["Deine Station „Garten“", "Gemessen um 14:05", "Heute 0,8° bis 4,1°", "Taupunkt 2,1°", "3 hPa weniger als vor 3 Std.", "aus Südwest, Böen 31 km/h", "Gerade 0,6 mm pro Std.", "Niedrig"]) {
    await expect(details).toContainText(text);
  }
  const rows = details.getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toContainText("Batterie schwach");
  await expect(rows.nth(0)).not.toContainText("Batterie schwach");
  expect(await outside(details)).toEqual([]);
  // Its words come with it, apart from the idle screen's.
  const words = async (query: string) => Object.keys(await (await page.request.get(`/api/idle-texts?locale=de${query}`)).json());
  expect(await words("&part=station")).toEqual(["weatherStation"]);
  expect(await words("")).not.toContain("weatherStation");
});

test("the widest values stay inside their tiles on a narrow phone", async ({ context }) => {
  const stub = new StationStub();
  for (const [weather, text] of [["sunny", "1.120 W/m²"], ["imperial", "29,77 inHg"]] as const) {
    stub.weather = weather;
    const page = await home(context, stub, { width: 360, height: 780 });
    await card(page).click();
    const value = page.getByTestId("weather-station-details").getByText(text, { exact: true });
    await expect(value).toBeVisible({ timeout: 30_000 });
    expect(await value.evaluate((el) => el.scrollWidth - el.clientWidth), text).toBeLessThanOrEqual(0);
    await page.close();
  }
});

test("in the designed Home a long name leaves the temperature its size", async ({ context }) => {
  const stub = new StationStub();
  const sizes: Record<string, number[]> = {};
  for (const weather of ["alone", "longName"] as const) {
    stub.weather = weather;
    const page = await open(context, stub, "/", { screen: "wall", width: 1080, height: 1920 });
    for (const { id } of BOXES) {
      const box = page.locator(`[data-layout-id=${id}]`);
      const value = box.getByText("3,4°", { exact: true });
      await expect(value).toBeVisible({ timeout: 90_000 });
      await expect(box.getByTestId("home-weather-station-name")).toContainText(weather === "alone" ? "Garten" : "Ecowitt");
      expect(await outside(box), id).toEqual([]);
      (sizes[id] ??= []).push(await value.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)));
    }
    await page.close();
  }
  for (const [id, [short, long]] of Object.entries(sizes)) {
    expect(long, id).toBe(short);
    expect(long, id).toBeGreaterThan(20);
  }
});

test("an old answer of the weather service does not date the station's temperature", async ({ context }) => {
  const stub = new StationStub();
  stub.weather = "oldService";
  const page = await open(context, stub, "/", { screen: "wall", width: 1080, height: 1920 });
  await expect(page.locator("[data-layout-id=tiny]")).toContainText("3,4°", { timeout: 90_000 });
  await expect(page.locator("[data-layout-id=tiny]")).toContainText("Leichter Regen");
  await expect(page.getByTestId("weather-stale")).toHaveCount(0);
});

test("every size of the designed Home's weather box holds the station's value", async ({ context }) => {
  const stub = new StationStub();
  stub.weather = "full";
  const page = await open(context, stub, "/", { screen: "wall", width: 1080, height: 1920 });
  for (const { id } of BOXES) {
    const box = page.locator(`[data-layout-id=${id}]`);
    await expect(box).toContainText("3,4°", { timeout: 90_000 });
    expect(await outside(box), id).toEqual([]);
  }
  expect(stub.hits.weather).toBeGreaterThan(0);
});

test("the idle screen shows the station's temperature in whole degrees", async ({ context }) => {
  const stub = new StationStub();
  stub.weather = "full";
  const page = await open(context, stub, "/", { screen: "idle", width: 1080, height: 1920 });
  await expect(page.getByTestId("screensaver-weather")).toHaveText("3°", { timeout: 90_000 });
});

test.describe("Settings → Weather", () => {
  const settings = (page: Page) => page.getByTestId("weather-station-settings");

  test("a station is connected through Home Assistant, its sensors named and hidden, and it is disconnected again", async ({ context }) => {
    const stub = new StationStub();
    const page = await open(context, stub, "/settings/weather");
    await expect(settings(page)).toBeVisible({ timeout: 90_000 });
    expect(stub.hits.entities, "asked only once it is chosen").toBe(0);
    await settings(page).getByRole("radio", { name: /Home Assistant/ }).click();
    // What the names gave away is chosen already; nothing measures UV, so it is not asked about.
    await expect(page.locator("#station-temperatureC")).toContainText("Garten Temperatur", { timeout: 30_000 });
    await expect(page.locator("#station-uvIndex")).toHaveCount(0);
    await settings(page).getByLabel("Name").fill("Garten");
    await settings(page).getByRole("button", { name: "Fühler hinzufügen" }).click();
    await page.locator("#station-sensor-0-temperature").click();
    await page.getByRole("option", { name: /Gewächshaus Temperatur/ }).click();
    await settings(page).getByRole("button", { name: "Verbinden" }).click();

    const connected = page.getByTestId("weather-station-connected");
    await expect(connected).toContainText("Verbunden, zuletzt um 14:05");
    expect(stub.saved[0]).toMatchObject({
      driver: "home_assistant", name: "Garten",
      config: { entities: { temperatureC: "sensor.garten_temperatur", pressureHpa: "sensor.garten_luftdruck" }, sensors: [{ temperatureC: "sensor.haus_temperatur" }] },
      sensors: [{ key: "sensor.haus_temperatur", shown: true }],
    });

    await connected.getByRole("button", { name: "Gewächshaus umbenennen" }).click();
    await page.getByRole("dialog").getByLabel("Name").fill("Omas Tomaten");
    await page.getByRole("dialog").getByRole("button", { name: "Speichern" }).click();
    await expect(connected).toContainText("Omas Tomaten");
    await connected.getByRole("switch", { name: "Omas Tomaten im Wetter zeigen" }).click();
    await expect(connected.getByRole("switch")).not.toBeChecked();
    // Everything is sent each time: the name and the connection are still there.
    expect(stub.saved.at(-1)).toMatchObject({ name: "Garten", config: stub.saved[0].config, sensors: [{ name: "Omas Tomaten", shown: false }] });

    await connected.getByRole("button", { name: "Trennen" }).click();
    expect(stub.removed, "asked first").toBe(0);
    await page.getByTestId("weather-station-disconnect").click();
    await expect(connected).toHaveCount(0);
    expect(stub.removed).toBe(1);
    await expect(settings(page).getByRole("radio", { name: /Keine/ })).toBeChecked();
  });

  test("on a narrow phone a long sensor name keeps clear of its values, and everything is big enough for a finger", async ({ context }) => {
    const stub = new StationStub();
    const long = "Ecowitt Gartenhaus Temperatur Sensor hinten links";
    stub.station = { ...CONNECTED, sensors: CONNECTED.sensors.map((s, i) => (i === 0 ? { ...s, name: long } : s)) };
    const page = await open(context, stub, "/settings/weather", { width: 360, height: 780 });
    const row = page.getByTestId("weather-station-connected").getByRole("listitem").filter({ hasText: long });
    await expect(row).toBeVisible({ timeout: 90_000 });
    const name = (await row.getByText(long, { exact: true }).boundingBox())!;
    const values = (await row.getByText("2,0° · 84 %").boundingBox())!;
    expect(name.height, "it takes more than one line").toBeGreaterThan(40);
    expect(name.y + name.height).toBeLessThanOrEqual(values.y + 0.5);
    for (const button of await page.getByTestId("weather-station-connected").getByRole("button").all())
      expect((await button.boundingBox())!.height, await button.textContent() ?? "").toBeGreaterThanOrEqual(44);
  });

  test("a PIN that has run out is not called a failed save", async ({ context }) => {
    const stub = new StationStub();
    stub.station = CONNECTED;
    stub.locked = true;
    const page = await open(context, stub, "/settings/weather");
    const one = page.getByTestId("weather-station-connected").getByRole("switch").first();
    await one.click({ timeout: 90_000 });
    await expect.poll(() => stub.saved.length).toBe(1);
    await page.waitForTimeout(1_500);
    // At once: a toast goes by itself, and an expectation that waits would see it gone.
    expect(await page.getByText("Nicht gespeichert").count()).toBe(0);

    stub.locked = false;
    stub.refuseSave = "unreachable";
    await one.click();
    await expect(page.getByText("Nicht gespeichert")).toBeVisible();
  });

  test("what goes wrong is said in words: no Home Assistant, and sensors without a value", async ({ context }) => {
    const stub = new StationStub();
    stub.refuseEntities = "not_connected";
    const page = await open(context, stub, "/settings/weather", { width: 390, height: 844 });
    await settings(page).getByRole("radio", { name: /Home Assistant/ }).click({ timeout: 90_000 });
    await expect(settings(page)).toContainText("Home Assistant ist noch nicht verbunden.");
    await expect(settings(page).getByRole("link", { name: "Home Assistant einrichten" })).toHaveAttribute("href", "/settings/homeassistant");

    stub.refuseEntities = null;
    stub.refuseSave = "no_values";
    await page.reload({ waitUntil: "domcontentloaded" });
    await settings(page).getByRole("radio", { name: /Home Assistant/ }).click({ timeout: 90_000 });
    await settings(page).getByRole("button", { name: "Verbinden" }).click({ timeout: 30_000 });
    await expect(settings(page).getByRole("alert")).toHaveText("Keiner der gewählten Sensoren hat gerade einen Wert.");
    await expect(page.getByTestId("weather-station-connected")).toHaveCount(0);
    expect(await outside(settings(page))).toEqual([]);
  });
});

for (const [size, width, height] of [["quer", 1280, 900], ["handy", 390, 844], ["kueche", 1080, 1920]] as const) {
  test(`pictures, ${size}`, async ({ browser }, { project }) => {
    test.skip(!SHOTS || project.name !== "desktop", "only when asked for");
    test.setTimeout(900_000);
    for (const dark of [false, true]) {
      const shot = async (name: string, stub: StationStub, path: string, look: Look, ready: (page: Page) => Promise<Locator | Page>) => {
        const context = await browser.newContext({ serviceWorkers: "block", timezoneId: "Europe/Berlin", locale: "de-DE" });
        const page = await open(context, stub, path, { width, height, dark, ...look });
        const target = await ready(page);
        await page.waitForTimeout(1_500);
        // A card on its own, without the bars that float over it.
        if (target !== page) await page.addStyleTag({ content: "nav { visibility: hidden !important } .sticky { position: static !important }" });
        await target.screenshot({ path: `${SHOTS}/${name}-${size}-${dark ? "dark" : "light"}.png` });
        await context.close();
      };
      for (const weather of ["full", "small", "quiet", "none", "alone"] as const) {
        const stub = new StationStub();
        stub.weather = weather;
        await shot(`karte-${weather}`, stub, "/", {}, async (page) => {
          await expect(card(page)).toContainText("°", { timeout: 90_000 });
          return card(page);
        });
      }
      const stub = new StationStub();
      stub.weather = "full";
      await shot("startseite", stub, "/", {}, async (page) => (await expect(strip(page)).toBeVisible({ timeout: 90_000 }), page));
      const dialog = async (page: Page) => {
        await card(page).click({ timeout: 90_000 });
        await expect(page.getByTestId("weather-station-details")).toBeVisible({ timeout: 30_000 });
      };
      await shot("detail-oben", stub, "/", {}, async (page) => (await dialog(page), page));
      await shot("detail", stub, "/", {}, async (page) => {
        await dialog(page);
        await page.getByTestId("weather-station-details").scrollIntoViewIfNeeded();
        return page.getByTestId("weather-station-details");
      });
      stub.station = CONNECTED;
      await shot("einstellungen", stub, "/settings/weather", {}, async (page) => (await expect(page.getByTestId("weather-station-connected")).toBeVisible({ timeout: 90_000 }), page.getByTestId("weather-station-settings")));
      await shot("einstellungen-seite", stub, "/settings/weather", {}, async (page) => (await expect(page.getByTestId("weather-station-connected")).toBeVisible({ timeout: 90_000 }), page.getByTestId("weather-station-settings").evaluate((el) => el.scrollIntoView({ block: "center" })), page));
      const fresh = new StationStub();
      await shot("einrichten", fresh, "/settings/weather", {}, async (page) => {
        await page.getByTestId("weather-station-settings").getByRole("radio", { name: /Home Assistant/ }).click({ timeout: 90_000 });
        await expect(page.locator("#station-temperatureC")).toContainText("Garten", { timeout: 30_000 });
        return page.getByTestId("weather-station-settings");
      });
      if (size !== "handy") {
        psql(`UPDATE layouts SET width = ${width}, height = ${height} WHERE name = '${prefix}wall'`);
        await shot("kasten", stub, "/", { screen: "wall" }, async (page) => (await expect(page.locator("[data-layout-id=tiny]")).toContainText("3,4°", { timeout: 90_000 }), page));
        await shot("ruhe", stub, "/", { screen: "idle" }, async (page) => (await expect(page.getByTestId("screensaver-weather")).toBeVisible({ timeout: 90_000 }), page));
      }
    }
  });
}
