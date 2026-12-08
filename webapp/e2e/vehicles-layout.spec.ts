import { expect, test, type Page } from "@playwright/test";
import { establishSession } from "./session";

/*
  /vehicles with two cars: the strip of compact cars from `sm` up (the
  1080×1920 portrait wall panel and the 1920×1080 landscape one), the tabs on
  a phone; nothing past the right edge; every control a fingertip; and a car
  picked in the strip is the card below. Chromium and WebKit both, because
  WebKit is where a layout rule quietly does nothing.

  The cars, Home Assistant and its history are stubbed, so the layout is the
  only thing under test. The service worker is blocked — it answers fetches
  before `page.route` sees them — and every stub counts its hits, so a route
  that never fired cannot be why this is green.

  With SHOT_DIR set it leaves screenshots of one car and two cars at 390×844,
  1080×1920 and 1920×1080, light and dark.
*/

const FAMILY_CODE = process.env.FAMILY_CODE ?? "";
test.skip(!FAMILY_CODE, "needs FAMILY_CODE to reach /vehicles");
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

const car = (id: string, vendor: string, nickname: string, position: number, config: Record<string, unknown>) => ({
  id,
  family_id: "stub",
  vendor,
  nickname,
  color: null,
  image_url: null,
  position,
  config,
  created_at: now,
});

const BLITZ = car("c0ffee00-0000-4000-8000-00000000b117", "tesla", "Blitz", 0, {
  allow_control: true,
  battery_level: "sensor.layout_blitz_battery",
  battery_range: "sensor.layout_blitz_range",
  charging_state: "sensor.layout_blitz_charging",
  charging_rate: "sensor.layout_blitz_power",
  time_to_full_charge: "sensor.layout_blitz_full",
  charge_limit: "number.layout_blitz_limit",
  charge_energy_added: "sensor.layout_blitz_added",
  cost_per_kwh: 0.3,
  locked: "lock.layout_blitz",
  climate_state: "climate.layout_blitz",
  charge_switch_entity: "switch.layout_blitz_charger",
  doors: "binary_sensor.layout_blitz_doors",
  windows: "binary_sensor.layout_blitz_windows",
  trunk: "cover.layout_blitz_trunk",
  inside_temperature: "sensor.layout_blitz_inside",
  outside_temperature: "sensor.layout_blitz_outside",
  odometer: "sensor.layout_blitz_odometer",
  tire_pressure_fl: "sensor.layout_blitz_fl",
  tire_pressure_fr: "sensor.layout_blitz_fr",
  tire_pressure_rl: "sensor.layout_blitz_rl",
  tire_pressure_rr: "sensor.layout_blitz_rr",
  location: "device_tracker.layout_blitz",
});
const ZOE = car("c0ffee00-0000-4000-8000-0000000020e0", "generic-ev", "Zoe", 1, {
  battery_level: "sensor.layout_zoe_battery",
  battery_range: "sensor.layout_zoe_range",
  locked: "binary_sensor.layout_zoe_lock",
  location: "sensor.layout_zoe_position",
});

const STATES = [
  ent("sensor.layout_blitz_battery", "64", { unit_of_measurement: "%", device_class: "battery" }),
  ent("sensor.layout_blitz_range", "312", { unit_of_measurement: "km" }),
  ent("sensor.layout_blitz_charging", "charging"),
  ent("sensor.layout_blitz_power", "11", { unit_of_measurement: "kW" }),
  ent("sensor.layout_blitz_full", "2.5", { unit_of_measurement: "h" }),
  ent("number.layout_blitz_limit", "80", { unit_of_measurement: "%" }),
  ent("sensor.layout_blitz_added", "18.4", { unit_of_measurement: "kWh" }),
  ent("lock.layout_blitz", "locked"),
  ent("climate.layout_blitz", "off", { hvac_modes: ["off", "heat_cool"], current_temperature: 14 }),
  ent("switch.layout_blitz_charger", "on"),
  ent("binary_sensor.layout_blitz_doors", "off", { device_class: "door" }),
  ent("binary_sensor.layout_blitz_windows", "off", { device_class: "window" }),
  ent("cover.layout_blitz_trunk", "closed", { supported_features: 3 }),
  ent("sensor.layout_blitz_inside", "14.5", { unit_of_measurement: "°C", device_class: "temperature" }),
  ent("sensor.layout_blitz_outside", "6.0", { unit_of_measurement: "°C", device_class: "temperature" }),
  ent("sensor.layout_blitz_odometer", "48211", { unit_of_measurement: "km", device_class: "distance" }),
  ent("sensor.layout_blitz_fl", "2.9", { unit_of_measurement: "bar", device_class: "pressure" }),
  ent("sensor.layout_blitz_fr", "2.9", { unit_of_measurement: "bar", device_class: "pressure" }),
  ent("sensor.layout_blitz_rl", "2.8", { unit_of_measurement: "bar", device_class: "pressure" }),
  ent("sensor.layout_blitz_rr", "2.8", { unit_of_measurement: "bar", device_class: "pressure" }),
  ent("device_tracker.layout_blitz", "Arbeit"),
  ent("sensor.layout_zoe_battery", "37", { unit_of_measurement: "%", device_class: "battery" }),
  ent("sensor.layout_zoe_range", "141", { unit_of_measurement: "km" }),
  ent("binary_sensor.layout_zoe_lock", "off", { device_class: "lock" }),
  ent("sensor.layout_zoe_position", "52.52,13.40"),
];

/** A day of battery and charging power, so the chart has something to draw. */
function history(ids: string[]) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return ids.map((entity_id) => ({
    entity_id,
    history: Array.from({ length: 12 }, (_, i) => ({
      state: entity_id.endsWith("_power") ? (i > 7 ? 11 : 0) : 30 + i * 3,
      timestamp: new Date(start.getTime() + i * 3_600_000).toISOString(),
    })),
  }));
}

async function stub(page: Page, cars: () => unknown[]) {
  const hits = { vehicles: 0, states: 0, history: 0, settings: 0 };
  await page.route(/\/api\/vehicles\?/, (route) => {
    hits.vehicles++;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ vehicles: cars() }) });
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
  await page.route(/\/api\/settings\?.*key=home_assistant(&|$)/, (route) => {
    hits.settings++;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ value: { url: "http://home-assistant.invalid:8123", access_token: "e2e-not-a-token", dashboards: [] } }),
    });
  });
  return hits;
}

const main = (page: Page) => page.locator("main#main-content");
const card = (page: Page) => page.getByTestId("vehicle-card");

/** Every button, tab and switch label in the page at least a fingertip in both directions. */
async function smallTargets(page: Page): Promise<string[]> {
  return main(page).evaluate((root) =>
    Array.from(root.querySelectorAll<HTMLElement>("button, [role='tab'], [data-tile-controls] label, a"))
      .filter((el) => el.tagName === "LABEL" || !el.closest("label"))
      .map((el) => ({ el, box: el.getBoundingClientRect(), style: getComputedStyle(el) }))
      .filter(({ box, style }) => box.width > 0 && style.visibility !== "hidden")
      .filter(({ box }) => box.width < 44 - 0.5 || box.height < 44 - 0.5)
      .map(({ el, box }) => `${el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30)} ${Math.round(box.width)}×${Math.round(box.height)}`),
  );
}

/** Nothing wider than the screen, and nothing in the card past its right edge. */
async function overflow(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > width + 0.5) out.push(`page ${document.documentElement.scrollWidth} > ${width}`);
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("main [data-tile], [data-testid='vehicle-compact'], [data-testid='vehicle-card'] *"))) {
      const box = el.getBoundingClientRect();
      if (box.width > 0 && box.right > width + 0.5) out.push(`${el.tagName} ${el.textContent?.slice(0, 20)} right ${Math.round(box.right)}`);
    }
    return out.slice(0, 5);
  });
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
  await page.goto("/vehicles", { waitUntil: "domcontentloaded" });
  await loaded;
  await page.waitForEvent("framenavigated", { timeout: 8_000 }).catch(() => undefined);
  await expect(card(page)).toBeVisible({ timeout: 30_000 });
}

const SIZES = [
  { width: 390, height: 844, strip: false },
  { width: 1080, height: 1920, strip: true },
  { width: 1920, height: 1080, strip: true },
];

test("two cars: a strip on the wall, tabs on a phone, and the picked car is the card", async ({ page, baseURL }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "sets its own viewports; desktop and webkit cover both engines");
  test.setTimeout(180_000);
  // 22:00 on the screen's clock: two and a half hours of charging end
  // tomorrow, so the day variant of "Full at" is the one on screen, every run.
  const evening = new Date();
  evening.setHours(22, 0, 0, 0);
  await page.clock.setFixedTime(evening);
  const hits = await stub(page, () => [BLITZ, ZOE]);
  await page.setViewportSize({ width: SIZES[0].width, height: SIZES[0].height });
  await open(page, baseURL, `claude-ha-vehicles-${testInfo.project.name}`);
  const engine = testInfo.project.name === "webkit" ? "webkit" : "chromium";

  for (const { width, height, strip } of SIZES) {
    await page.setViewportSize({ width, height });
    const tag = `${engine}-${width}x${height}`;
    // Back to the first car for each size.
    if (strip) await page.getByTestId("vehicle-strip").getByRole("button", { name: /Blitz/ }).click();
    else await page.getByTestId("vehicle-tabs").getByText("Blitz", { exact: true }).click();
    await expect(card(page).getByTestId("vehicle-battery")).toHaveText("64%");

    await expect(page.getByTestId("vehicle-strip")).toBeVisible({ visible: strip });
    await expect(page.getByTestId("vehicle-tabs")).toBeVisible({ visible: !strip });
    if (strip) await expect(page.getByTestId("vehicle-strip").getByTestId("vehicle-compact")).toHaveCount(2);

    // The card: charging says when it is full, where it is by name, controls on.
    await expect(card(page).getByTestId("vehicle-charging")).toHaveText(/^Full\s(?:\S+\s)?at\s\S+$/);
    await expect(card(page)).toContainText("Arbeit");
    await expect(card(page).getByRole("switch", { name: "Air conditioning" })).toBeVisible();
    await expect(card(page).getByTestId("vehicle-history")).toBeVisible();
    // The stock picture has loaded (not a broken image, not a blank frame in the shot).
    // Generous: the dev server's first static file can take half a minute while it compiles.
    await expect
      .poll(() => card(page).locator('[data-vehicle-picture="image"]').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), {
        timeout: 60_000,
      })
      .toBe(true);

    expect(await overflow(page)).toEqual([]);
    expect(await smallTargets(page)).toEqual([]);
    await shoot(page, `${tag}-two-cars`);

    // The other car: its own card, read-only, with no position printed.
    if (strip) await page.getByTestId("vehicle-strip").getByRole("button", { name: /Zoe/ }).click();
    else await page.getByTestId("vehicle-tabs").getByText("Zoe", { exact: true }).click();
    await expect(card(page).getByTestId("vehicle-battery")).toHaveText("37%");
    await expect(card(page)).not.toContainText("52.52");
    // Nothing about charging configured: no "Not charging" made up.
    await expect(card(page).getByTestId("vehicle-charging")).toHaveCount(0);
    await expect(card(page).getByRole("switch")).toHaveCount(0);
    if (strip) await expect(page.getByTestId("vehicle-strip").getByRole("button", { name: /Zoe/ })).toHaveAttribute("aria-pressed", "true");
    expect(await overflow(page)).toEqual([]);
    expect(await smallTargets(page)).toEqual([]);
    await shoot(page, `${tag}-second-car`);
  }
  expect(hits.vehicles).toBeGreaterThan(0);
  expect(hits.states).toBeGreaterThan(0);
  expect(hits.history).toBeGreaterThan(0);
  expect(hits.settings).toBeGreaterThan(0);
});

test("one car: no strip and no tabs, just the card", async ({ page, baseURL }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "sets its own viewports; desktop and webkit cover both engines");
  test.setTimeout(120_000);
  const hits = await stub(page, () => [BLITZ]);
  await page.setViewportSize({ width: SIZES[0].width, height: SIZES[0].height });
  await open(page, baseURL, `claude-ha-vehicles-${testInfo.project.name}`);
  const engine = testInfo.project.name === "webkit" ? "webkit" : "chromium";
  for (const { width, height } of SIZES) {
    await page.setViewportSize({ width, height });
    await expect(card(page).getByTestId("vehicle-battery")).toHaveText("64%");
    await expect(page.getByTestId("vehicle-strip")).toHaveCount(0);
    await expect(page.getByTestId("vehicle-tabs")).toHaveCount(0);
    expect(await overflow(page)).toEqual([]);
    expect(await smallTargets(page)).toEqual([]);
    await shoot(page, `${engine}-${width}x${height}-one-car`);
  }
  expect(hits.vehicles).toBeGreaterThan(0);
  expect(hits.states).toBeGreaterThan(0);
});
