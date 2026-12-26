import { test, expect, type Page, type Request } from "@playwright/test";
import { establishSession } from "./session";
import { SCREENSAVER_PREVIEW_EVENT } from "../src/lib/screensaver-gate";

/**
 * The screensaver's code is fetched after the first load (src/lib/on-demand.ts).
 * On a wall screen it still has to appear when the network is gone, and on one
 * whose build the server no longer has. The rules in between are in
 * on-demand.spec.ts; this is the real page.
 */
const FAMILY_CODE = process.env.FAMILY_CODE ?? "";
test.skip(!FAMILY_CODE, "needs a running stack");
// The service worker would answer a chunk from its cache, and the test would pass on that.
test.use({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });

const isChunk = (url: string) => /\/_next\/static\/chunks\/[^?]+\.js(\?|$)/.test(url);
const saver = (page: Page) => page.getByTestId("screensaver-clock-digits");
const start = (page: Page) => page.evaluate((name) => void window.dispatchEvent(new CustomEvent(name, { detail: null })), SCREENSAVER_PREVIEW_EVENT);

async function home(page: Page) {
  // WebKit: /join, where the session was made, may still be navigating.
  await expect(async () => void (await page.goto("/", { waitUntil: "domcontentloaded" }))).toPass({ timeout: 60_000 });
  await expect(page.locator('nav a[href="/todos"]:visible').first()).toBeVisible({ timeout: 60_000 });
}

test("an idle screen has the screensaver ready: it appears without a network", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await establishSession(page, FAMILY_CODE, `claude-on-demand ${testInfo.project.name}`);
  const waiting = new Set<Request>();
  let last = Date.now();
  page.on("request", (request) => {
    if (isChunk(request.url())) waiting.add(request);
  });
  const settled = (request: Request) => {
    if (waiting.delete(request)) last = Date.now();
  };
  page.on("requestfinished", settled);
  page.on("requestfailed", settled);
  await home(page);
  // Idle at the latest after 5 s; then until nothing more is fetched.
  await page.waitForTimeout(6_000);
  await expect.poll(() => waiting.size === 0 && Date.now() - last > 3_000, { timeout: 90_000 }).toBe(true);

  await page.context().setOffline(true);
  await start(page);
  await expect(saver(page)).toBeVisible({ timeout: 10_000 });
  await page.context().setOffline(false);
});

test("a screen on a build the server no longer has reloads onto the new one, and the screensaver appears", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await establishSession(page, FAMILY_CODE, `claude-on-demand ${testInfo.project.name}`);
  // The update comes before the page was ever idle: nothing is preloaded in the first document.
  await page.addInitScript(() => {
    if (sessionStorage.getItem("on-demand-second-load")) return;
    sessionStorage.setItem("on-demand-second-load", "1");
    window.requestIdleCallback = () => 0;
    window.cancelIdleCallback = () => {};
  });
  const loaded = new Set<string>();
  page.on("request", (request) => {
    if (isChunk(request.url())) loaded.add(new URL(request.url()).pathname);
  });
  await home(page);
  await page.waitForTimeout(3_000);

  const old = new Set(loaded);
  let gone = 0;
  let reloads = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) reloads += 1;
  });
  await page.route((url) => isChunk(url.href), async (route) => {
    if (reloads === 0 && !old.has(new URL(route.request().url()).pathname)) {
      gone += 1;
      await route.fulfill({ status: 404, contentType: "text/plain", body: "Not Found" });
      return;
    }
    await route.continue();
  });

  await start(page);
  await expect.poll(() => reloads, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(gone).toBeGreaterThan(0);
  await expect(page.locator('nav a[href="/todos"]:visible').first()).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(2_000);
  await start(page);
  await expect(saver(page)).toBeVisible({ timeout: 30_000 });
});
