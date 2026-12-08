import { expect, test, type Page } from "@playwright/test";
import { establishSession } from "./session";

/*
  /energy in a browser: the flow's text is at least 14 px on a 390 px phone
  (an SVG's font size is in its own units, so only the rendered page can say
  what a person reads); on a 1920×1080 wall the flow and the figures sit side
  by side with the charts below, on a phone they stack; every figure appears
  once; nothing runs past the right edge; every control is a fingertip.
  Chromium and WebKit both, because WebKit is where a layout rule quietly does
  nothing.

  Home Assistant, its history and statistics, and the cars are stubbed, so
  the layout is the only thing under test. The service worker is blocked — it
  answers fetches before `page.route` sees them — and every stub counts its
  hits, so a route that never fired cannot be why this is green.

  With SHOT_DIR set it leaves screenshots of a full house, one without a
  battery and one without prices at 390×844, 1080×1920 and 1920×1080, light
  and dark.
*/

const FAMILY_CODE = process.env.FAMILY_CODE ?? "";
test.skip(!FAMILY_CODE, "needs FAMILY_CODE to reach /energy");
test.use({ serviceWorkers: "block" });

const now = new Date().toISOString();
const ent = (entity_id: string, state: string, attributes: Record<string, unknown> = {}) => ({
  entity_id,
  domain: entity_id.split(".")[0],
  name: entity_id,
  state,
  attributes,
  last_changed: now,
});

const FULL = {
  solar_power: "sensor.layout_solar",
  home_consumption: "sensor.layout_house",
  grid_power: "sensor.layout_grid",
  battery_power: "sensor.layout_bat",
  battery_soc: "sensor.layout_soc",
  solar_energy_today: "sensor.layout_solar_total",
  grid_import: "sensor.layout_import_total",
  grid_export: "sensor.layout_export_total",
  battery_energy_in: "sensor.layout_bat_in",
  battery_energy_out: "sensor.layout_bat_out",
  grid_to_battery_energy: "sensor.layout_g2b",
  cost_per_kwh_import: 0.3,
  cost_per_kwh_export: 0.08,
};
const { battery_power: _bp, battery_soc: _bs, battery_energy_in: _bi, battery_energy_out: _bo, grid_to_battery_energy: _g2b, ...NO_BATTERY } = FULL;
const { cost_per_kwh_import: _ci, cost_per_kwh_export: _ce, ...NO_PRICES } = FULL;

const kwh = { unit_of_measurement: "kWh", device_class: "energy" };
const STATES = [
  ent("sensor.layout_solar", "4200", { unit_of_measurement: "W", device_class: "power" }),
  ent("sensor.layout_house", "1.3", { unit_of_measurement: "kW", device_class: "power" }),
  ent("sensor.layout_grid", "-1600", { unit_of_measurement: "W", device_class: "power" }),
  ent("sensor.layout_bat", "1300", { unit_of_measurement: "W", device_class: "power" }),
  ent("sensor.layout_soc", "64", { unit_of_measurement: "%", device_class: "battery" }),
  ent("sensor.layout_solar_total", "0", kwh),
  ent("sensor.layout_import_total", "0", kwh),
  ent("sensor.layout_export_total", "0", kwh),
  ent("sensor.layout_bat_in", "0", kwh),
  ent("sensor.layout_bat_out", "0", kwh),
  ent("sensor.layout_g2b", "0", kwh),
  ent("sensor.layout_car_battery", "58", { unit_of_measurement: "%", device_class: "battery" }),
  ent("sensor.layout_car_charging", "charging"),
  ent("sensor.layout_car_power", "7.4", { unit_of_measurement: "kW" }),
];
const TODAY: Record<string, number> = {
  "sensor.layout_solar_total": 18.4,
  "sensor.layout_import_total": 3.1,
  "sensor.layout_export_total": 6.2,
  "sensor.layout_bat_in": 4.5,
  "sensor.layout_bat_out": 2.8,
  "sensor.layout_g2b": 0.4,
};
const CAR = {
  id: "c0ffee00-0000-4000-8000-0000000e1ec7",
  family_id: "stub",
  vendor: "generic-ev",
  nickname: "Volt",
  color: null,
  image_url: null,
  position: 0,
  config: { battery_level: "sensor.layout_car_battery", charging_state: "sensor.layout_car_charging", charging_rate: "sensor.layout_car_power" },
  created_at: now,
};

/** A day of power, so the chart has something to draw. */
function history(ids: string[]) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return ids.map((entity_id) => ({
    entity_id,
    history: Array.from({ length: 24 }, (_, i) => ({
      state: entity_id.endsWith("_soc")
        ? 30 + Math.round(40 * Math.max(0, Math.sin(((i - 7) / 12) * Math.PI)))
        : Math.max(0, Math.round((entity_id.endsWith("_house") ? 1500 : 4000) * Math.sin(((i - (entity_id.endsWith("_bat") ? 8 : 6)) / 12) * Math.PI))) + (entity_id.endsWith("_house") ? 400 : 0),
      timestamp: new Date(start.getTime() + i * 3_600_000).toISOString(),
    })),
  }));
}

async function stub(page: Page, config: Record<string, unknown>) {
  const hits = { settings: 0, states: 0, history: 0, statistics: 0, vehicles: 0 };
  await page.route(/\/api\/settings\?.*key=home_assistant(&|$)/, (route) => {
    hits.settings++;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ value: { url: "http://home-assistant.invalid:8123", access_token: "e2e-not-a-token", dashboards: [], energy_config: config } }),
    });
  });
  await page.route(/\/api\/homeassistant\/family-states\?/, (route) => {
    hits.states++;
    return route.fulfill({
      status: 200,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
      body: JSON.stringify({ entities: STATES, fetchedAt: now }),
    });
  });
  await page.route(/\/api\/homeassistant\/history\?/, (route) => {
    hits.history++;
    const ids = (new URL(route.request().url()).searchParams.get("entity_ids") ?? "").split(",").filter(Boolean);
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ histories: history(ids) }) });
  });
  await page.route(/\/api\/homeassistant\/statistics\?/, (route) => {
    hits.statistics++;
    const params = new URL(route.request().url()).searchParams;
    const ids = (params.get("statistic_ids") ?? "").split(",").filter((id) => id in TODAY);
    if (params.get("source") === "statistics") {
      const starts = (params.get("bucket_starts") ?? "").split(",").map(Number);
      const statistics = Object.fromEntries(
        ids.map((id) => [id, starts.map((start, i) => ({ start, change: TODAY[id] * (0.7 + ((i * 37) % 10) / 20) }))]),
      );
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ statistics, source: "statistics", missing: [] }) });
    }
    const statistics = Object.fromEntries(ids.map((id) => [id, [{ change: TODAY[id] }]]));
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ statistics }) });
  });
  await page.route(/\/api\/vehicles\?/, (route) => {
    hits.vehicles++;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ vehicles: [CAR] }) });
  });
  return hits;
}

const main = (page: Page) => page.locator("main#main-content");

/** Every button and link in the page at least a fingertip in both directions. */
async function smallTargets(page: Page): Promise<string[]> {
  return main(page).evaluate((root) =>
    Array.from(root.querySelectorAll<HTMLElement>("button, a, [role='switch']"))
      .map((el) => ({ el, box: el.getBoundingClientRect(), style: getComputedStyle(el) }))
      .filter(({ box, style }) => box.width > 0 && style.visibility !== "hidden")
      .filter(({ box }) => box.width < 44 - 0.5 || box.height < 44 - 0.5)
      .map(({ el, box }) => `${el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30)} ${Math.round(box.width)}×${Math.round(box.height)}`),
  );
}

async function overflow(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > width + 0.5) out.push(`page ${document.documentElement.scrollWidth} > ${width}`);
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("main [data-tile], main [data-energy-now] span, main [data-energy-flow] text"))) {
      const box = el.getBoundingClientRect();
      if (box.width > 0 && box.right > width + 0.5) out.push(`${el.tagName} ${el.textContent?.slice(0, 20)} right ${Math.round(box.right)}`);
    }
    return out.slice(0, 5);
  });
}

/** Each `<text>` of the flow at the size it is drawn on screen, in CSS px. */
async function flowTextSizes(page: Page): Promise<{ text: string; px: number }[]> {
  return page.locator("[data-energy-flow]").evaluate((svg) =>
    Array.from(svg.querySelectorAll<SVGTextElement>("text")).map((t) => {
      const scale = t.getScreenCTM()?.a ?? 1;
      return { text: t.textContent ?? "", px: Math.round(parseFloat(getComputedStyle(t).fontSize) * scale * 10) / 10 };
    }),
  );
}

async function shoot(page: Page, name: string) {
  const dir = process.env.SHOT_DIR;
  if (!dir) return;
  for (const scheme of ["light", "dark"] as const) {
    await page.evaluate((s) => {
      if (!document.getElementById("shot-no-transitions")) {
        const style = document.createElement("style");
        style.id = "shot-no-transitions";
        style.textContent = "*,*::before,*::after{transition:none!important;animation:none!important}";
        document.head.appendChild(style);
      }
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(s);
      document.documentElement.style.colorScheme = s;
    }, scheme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${dir}/${name}-${scheme}.png`, fullPage: true });
  }
}

async function open(page: Page, baseURL: string | undefined, device: string) {
  await establishSession(page, FAMILY_CODE, device);
  await page.context().addCookies([{ name: "NEXT_LOCALE", value: "en", url: baseURL ?? "http://localhost:3000" }]);
  // The app re-navigates to the same URL a moment after a load; WebKit on the
  // dev server late enough to collide with what follows. Wait for it once.
  const loaded = page.waitForEvent("framenavigated", { timeout: 8_000 }).catch(() => undefined);
  await page.goto("/energy", { waitUntil: "domcontentloaded" });
  await loaded;
  await page.waitForEvent("framenavigated", { timeout: 8_000 }).catch(() => undefined);
  await expect(page.locator("[data-energy-flow]")).toBeVisible({ timeout: 60_000 });
}

const SIZES = [
  { width: 390, height: 844 },
  { width: 1080, height: 1920 },
  { width: 1920, height: 1080 },
];

const SETUPS = [
  { name: "full", config: FULL },
  { name: "no-battery", config: NO_BATTERY },
  { name: "no-prices", config: NO_PRICES },
];

for (const setup of SETUPS) {
  test(`energy, ${setup.name}: flow text a phone can read, side by side on the wall, stacked on a phone`, async ({ page, baseURL }, testInfo) => {
    test.skip(testInfo.project.name === "mobile", "sets its own viewports; desktop and webkit cover both engines");
    test.setTimeout(180_000);
    const hits = await stub(page, setup.config);
    await page.setViewportSize(SIZES[0]);
    await open(page, baseURL, `claude-ha-energy-${testInfo.project.name}`);
    const engine = testInfo.project.name === "webkit" ? "webkit" : "chromium";

    // What is configured, and only that.
    await expect(page.locator("[data-energy-flow] [data-node='battery']")).toHaveCount(setup.name === "no-battery" ? 0 : 1);
    await expect(page.locator("[data-energy-flow] [data-node='ev']")).toContainText("7.4 kW");
    await expect(page.locator("[data-figure='cost']")).toHaveCount(setup.name === "no-prices" ? 0 : 1);
    await expect(page.locator("[data-figure='solar']")).toContainText("18.4 kWh");

    for (const size of SIZES) {
      await page.setViewportSize(size);
      await page.waitForTimeout(400);
      const tag = `${engine}-${size.width}x${size.height}`;

      if (size.width === 390) {
        const small = (await flowTextSizes(page)).filter((s) => s.px < 14);
        expect(small, "flow text below 14 px at 390").toEqual([]);
      }

      const flow = await page.getByTestId("energy-flow-card").boundingBox();
      const figures = await page.getByTestId("energy-figures").boundingBox();
      const charts = await page.getByTestId("energy-charts").boundingBox();
      expect(flow && figures && charts).toBeTruthy();
      if (size.width >= 1280) {
        // Side by side: the figures beside the flow, sharing its rows, the charts under both.
        expect(figures!.x).toBeGreaterThanOrEqual(flow!.x + flow!.width - 0.5);
        expect(figures!.y).toBeLessThan(flow!.y + flow!.height);
        expect(charts!.y).toBeGreaterThanOrEqual(Math.max(flow!.y + flow!.height, figures!.y + figures!.height) - 0.5);
      } else {
        expect(figures!.y).toBeGreaterThanOrEqual(flow!.y + flow!.height - 0.5);
        expect(charts!.y).toBeGreaterThanOrEqual(figures!.y + figures!.height - 0.5);
      }

      // Each figure once.
      const keys = await page.locator("[data-figure]").evaluateAll((els) => els.map((e) => e.getAttribute("data-figure")));
      expect(keys.length).toBeGreaterThan(4);
      expect(new Set(keys).size).toBe(keys.length);

      expect(await overflow(page)).toEqual([]);
      expect(await smallTargets(page)).toEqual([]);
      await shoot(page, `${tag}-${setup.name}`);
    }
    expect(hits.settings).toBeGreaterThan(0);
    expect(hits.states).toBeGreaterThan(0);
    expect(hits.statistics).toBeGreaterThan(0);
    expect(hits.history).toBeGreaterThan(0);
    expect(hits.vehicles).toBeGreaterThan(0);
  });
}
