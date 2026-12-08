import { expect, test, type Page } from "@playwright/test";
import { establishSession } from "./session";

/*
  The live safety banner in a browser: a smoke detector and a leak sensor that
  Home Assistant reports as on put a banner at the top of every page — Home
  (today's and a designed one), the room screen and the calendar — above the
  page's own content and clear of the navigation, at 390 px and on a
  1920×1080 wall. Chromium and WebKit both, because WebKit is where a layout
  rule quietly does nothing.

  Home Assistant (its setting and the family's one poll) is stubbed, and so is
  a designed Home for that test (the layouts and this device's row, which
  the browser reads from PostgREST). The service worker is blocked — it
  answers fetches before `page.route` sees them — and every stub counts its
  hits, so a route that never fired cannot be why this is green.

  With SHOT_DIR set it leaves screenshots at 390×844, 1080×1920 and
  1920×1080, light and dark.
*/

const FAMILY_CODE = process.env.FAMILY_CODE ?? "";
test.skip(!FAMILY_CODE, "needs FAMILY_CODE to reach the app");
test.use({ serviceWorkers: "block" });

const now = Date.now();
const ent = (entity_id: string, state: string, attributes: Record<string, unknown>, minutesAgo: number) => ({
  entity_id,
  domain: entity_id.split(".")[0],
  name: String(attributes.friendly_name ?? entity_id),
  state,
  attributes,
  last_changed: new Date(now - minutesAgo * 60_000).toISOString(),
});

const STATES = [
  ent("binary_sensor.layout_kitchen_smoke", "on", { friendly_name: "Kitchen detector", device_class: "smoke" }, 4),
  ent("binary_sensor.layout_washer_leak", "on", { friendly_name: "Washing machine leak sensor", device_class: "moisture" }, 12),
  ent("binary_sensor.layout_front_door", "on", { friendly_name: "Front door", device_class: "door" }, 1),
];

const LAYOUT_ID = "c0ffee00-0000-4000-8000-00000000a1e7";
const LAYOUT = {
  id: LAYOUT_ID,
  family_id: "stub",
  name: "claude-safety-layout",
  width: 1920,
  height: 1080,
  grid: 48,
  items: [],
  home: [
    { id: "clock", widget: "clock", x: 0, y: 0, w: 24, h: 8, text: "L" },
    { id: "weather", widget: "weather", x: 24, y: 0, w: 24, h: 8, text: "M" },
    { id: "tasks", widget: "tasks", x: 0, y: 8, w: 48, h: 16, text: "M" },
  ],
  created_at: new Date(now).toISOString(),
  updated_at: new Date(now).toISOString(),
};

async function stub(page: Page, opts: { designed: boolean }) {
  const hits = { settings: 0, states: 0, layouts: 0, device: 0 };
  await page.route(/\/api\/settings\?.*key=home_assistant(&|$)/, (route) => {
    hits.settings++;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ value: { url: "http://home-assistant.invalid:8123", access_token: "e2e-not-a-token", dashboards: [] } }),
    });
  });
  await page.route(/\/api\/homeassistant\/family-states\?/, (route) => {
    hits.states++;
    return route.fulfill({
      status: 200,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
      body: JSON.stringify({ entities: STATES, fetchedAt: new Date().toISOString() }),
    });
  });
  if (opts.designed) {
    await page.route(/\/rest\/v1\/layouts\?/, (route) => {
      hits.layouts++;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([LAYOUT]) });
    });
    // This device as a kiosk with the layout: the designed Home's own decision.
    await page.route(/\/rest\/v1\/devices\?.*select=id%2Cis_kiosk|\/rest\/v1\/devices\?.*select=id,is_kiosk/, (route) => {
      hits.device++;
      const one = (route.request().headers()["accept"] ?? "").includes("vnd.pgrst.object");
      const row = { id: "stub-device", is_kiosk: true, layout_id: LAYOUT_ID, has_presence_sensor: false, display_policy: null };
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(one ? row : [row]) });
    });
  }
  return hits;
}

async function shoot(page: Page, name: string) {
  const dir = process.env.SHOT_DIR;
  if (!dir) return;
  for (const scheme of ["light", "dark"] as const) {
    await page.evaluate((s) => {
      if (!document.getElementById("shot-no-transitions")) {
        const style = document.createElement("style");
        style.id = "shot-no-transitions";
        style.textContent = "*,*::before,*::after{transition:none!important;animation:none!important}nextjs-portal{display:none!important}";
        document.head.appendChild(style);
      }
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(s);
      document.documentElement.style.colorScheme = s;
    }, scheme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${dir}/${name}-${scheme}.png` });
  }
}

async function open(page: Page, baseURL: string | undefined, device: string, path: string) {
  await establishSession(page, FAMILY_CODE, device);
  await page.context().addCookies([{ name: "NEXT_LOCALE", value: "en", url: baseURL ?? "http://localhost:3000" }]);
  // The app re-navigates to the same URL a moment after a load; WebKit on the
  // dev server late enough to collide with what follows. Wait for it once.
  const loaded = page.waitForEvent("framenavigated", { timeout: 8_000 }).catch(() => undefined);
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await loaded;
  await page.waitForEvent("framenavigated", { timeout: 8_000 }).catch(() => undefined);
  await expect(page.getByTestId("safety-banner")).toBeVisible({ timeout: 60_000 });
}

const SIZES = [
  { width: 390, height: 844 },
  { width: 1080, height: 1920 },
  { width: 1920, height: 1080 },
];

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5;

/** The navigation bar on screen at this size (the phone's or the desktop's). */
async function navBox(page: Page): Promise<Box | null> {
  return page.evaluate(() => {
    for (const nav of Array.from(document.querySelectorAll("nav"))) {
      const r = nav.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && getComputedStyle(nav).position === "fixed") return { x: r.x, y: r.y, width: r.width, height: r.height };
    }
    return null;
  });
}

async function checkPlacement(page: Page, what: string) {
  const banner = page.getByTestId("safety-banner");
  await expect(banner).toBeVisible();
  await expect(banner.locator("[data-safety-line]")).toHaveCount(2);
  await expect(banner).toContainText("Smoke");
  await expect(banner).toContainText("Kitchen detector");
  await expect(banner).toContainText("Leak");
  const b = (await banner.boundingBox())!;
  const viewport = page.viewportSize()!;
  // At the top of the screen, the whole width it is given, nothing past the right edge.
  expect(b.y, `${what}: banner at the top`).toBeLessThan(40);
  expect(b.x + b.width, `${what}: inside the screen`).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 0.5), `${what}: no sideways scroll`).toBe(true);
  // Above the page's own content, not over it.
  const main = (await page.locator("main#main-content").first().boundingBox())!;
  expect(main.y, `${what}: page content below the banner`).toBeGreaterThanOrEqual(b.y + b.height - 0.5);
  // Clear of the navigation bar.
  const nav = await navBox(page);
  expect(nav, `${what}: a navigation bar`).not.toBeNull();
  expect(overlaps(b, nav!), `${what}: banner clear of the nav`).toBe(false);
}

const PAGES = [
  { name: "home", path: "/", ready: 'main [data-festival-anchor="clock"]' },
  { name: "room-screen", path: "/home-automation", ready: "main#main-content" },
  { name: "calendar", path: "/calendar", ready: "main#main-content" },
];

for (const p of PAGES) {
  test(`safety banner on ${p.name}: above the page and clear of the nav, phone to wall`, async ({ page, baseURL }, testInfo) => {
    test.skip(testInfo.project.name === "mobile", "sets its own viewports; desktop and webkit cover both engines");
    test.setTimeout(180_000);
    const hits = await stub(page, { designed: false });
    await page.setViewportSize(SIZES[0]);
    await open(page, baseURL, `claude-ha-safety-${testInfo.project.name}`, p.path);
    await expect(page.locator(p.ready).first()).toBeVisible({ timeout: 60_000 });
    const engine = testInfo.project.name === "webkit" ? "webkit" : "chromium";

    for (const size of SIZES) {
      await page.setViewportSize(size);
      await page.waitForTimeout(400);
      await checkPlacement(page, `${p.name} ${size.width}x${size.height}`);
      await shoot(page, `safety-${p.name}-${engine}-${size.width}x${size.height}`);
    }

    // A tap on a line opens that sensor.
    await page.getByTestId("safety-banner").locator("[data-safety-line]").first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByRole("dialog")).toContainText("Washing machine leak sensor");

    expect(hits.settings, "the Home Assistant setting stub was used").toBeGreaterThan(0);
    expect(hits.states, "the family's poll stub was used").toBeGreaterThan(0);
  });
}

test("safety banner on a designed Home: above the layout, the notices strip under it, nothing scrolls", async ({ page, baseURL }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "sets its own viewports; desktop and webkit cover both engines");
  test.setTimeout(180_000);
  const hits = await stub(page, { designed: true });
  await page.setViewportSize(SIZES[2]);
  await open(page, baseURL, `claude-ha-safety-${testInfo.project.name}`, "/");
  await expect(page.getByTestId("designed-home")).toBeVisible({ timeout: 60_000 });
  const engine = testInfo.project.name === "webkit" ? "webkit" : "chromium";

  let designedSeen = 0;
  // The wall first; a phone-wide screen keeps the responsive Home even with a layout (layouts-home-live).
  for (const size of [...SIZES].reverse()) {
    await page.setViewportSize(size);
    await page.waitForTimeout(800);
    const what = `designed ${size.width}x${size.height}`;
    await checkPlacement(page, what);
    if ((await page.getByTestId("designed-home").count()) === 0) {
      // The layout is a landscape one: a portrait panel or a phone-wide screen draws today's Home instead.
      expect(size.width < 768 || size.height > size.width, `${what}: only portrait or a phone leaves the designed Home`).toBe(true);
      continue;
    }
    designedSeen++;
    const b = (await page.getByTestId("safety-banner").boundingBox())!;
    // The notices strip slides in at the top of the layout, which is under the banner.
    const strip = (await page.getByTestId("home-notices-strip").boundingBox())!;
    expect(strip.y, `${what}: notices strip under the banner`).toBeGreaterThanOrEqual(b.y + b.height - 0.5);
    // The layout is the screen less the banner and the nav: it still does not scroll.
    const home = (await page.getByTestId("designed-home").boundingBox())!;
    const nav = (await navBox(page))!;
    expect(home.y + home.height, `${what}: layout ends at the nav`).toBeLessThanOrEqual(nav.y + 1);
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1), `${what}: nothing scrolls`).toBe(true);
    await shoot(page, `safety-designed-home-${engine}-${size.width}x${size.height}`);
  }

  expect(designedSeen, "the designed Home was measured").toBeGreaterThan(0);
  expect(hits.states, "the family's poll stub was used").toBeGreaterThan(0);
  expect(hits.layouts, "the layouts stub was used").toBeGreaterThan(0);
  expect(hits.device, "the device stub was used").toBeGreaterThan(0);
});
