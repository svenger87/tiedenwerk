import { test, expect, request as pwRequest, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { postJoin } from "./session";
import { psql, psqlRow, sqlText } from "./helpers/assistant-connect";

/**
 * A wall screen nobody touches keeps itself current: it learns of a new
 * server build although it never leaves Home, reloads onto it by itself, and
 * its screensaver gets past a photo that will not load. In a family of its
 * own, removed afterwards. FAMILY_CODE says there is a stack.
 */

test.skip(!process.env.FAMILY_CODE, "needs FAMILY_CODE and a running stack");
test.describe.configure({ mode: "serial" });

const BASE = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
const MIN = 60_000;

let prefix = "";
let famId = "";
let familyJson: Record<string, unknown>;
let device: { id: string } & Record<string, unknown>;
let api: APIRequestContext;

function setting(key: string, value: unknown) {
  psql(`DELETE FROM settings WHERE family_id = '${famId}' AND key = ${sqlText(key)}`);
  psql(`INSERT INTO settings (family_id, key, value) VALUES ('${famId}', ${sqlText(key)}, ${sqlText(JSON.stringify(value))}::jsonb)`);
}

async function wall(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: "en-US",
    serviceWorkers: "block",
    reducedMotion: "reduce",
    storageState: await api.storageState(),
  });
  await ctx.addCookies([
    { name: "tiedenwerk-family", value: encodeURIComponent(JSON.stringify({ state: { family: familyJson, device: { ...device, is_kiosk: true } }, version: 0 })), url: BASE },
  ]);
  return { ctx, page: await ctx.newPage() };
}

test.beforeAll(async ({}, info) => {
  test.setTimeout(90_000);
  prefix = `claude-wallnow-${info.project.name}-`;
  psql(`DELETE FROM families WHERE name = '${prefix}family'`);
  const code = `CW${randomBytes(4).toString("hex").toUpperCase()}`;
  famId = psqlRow(`INSERT INTO families (name, join_code, setup_completed) VALUES ('${prefix}family', '${code}', true) RETURNING id`);
  api = await pwRequest.newContext({ baseURL: BASE });
  const res = await postJoin(api, { joinCode: code, hardwareId: `${prefix}${Date.now()}`, deviceName: `${prefix}wall` });
  expect(res.ok(), await res.text()).toBe(true);
  const body = (await res.json()) as { family: Record<string, unknown>; device: { id: string } & Record<string, unknown> };
  familyJson = body.family;
  device = body.device;
  psql(`UPDATE devices SET is_kiosk = true WHERE id = '${device.id}'`);
  setting("screensaver", { screensaverTimeout: 0, weatherEffects: false, showForecast: false });
});

test.afterAll(async () => {
  if (famId) {
    psql(`DELETE FROM devices WHERE family_id = '${famId}'`);
    psql(`DELETE FROM settings WHERE family_id = '${famId}'`);
    psql(`DELETE FROM families WHERE id = '${famId}'`);
  }
  await api?.dispose();
});

const notice = (page: Page) => page.locator("[data-sonner-toast]").filter({ hasText: "Update available" });

test("the live-update stream names the server's build first, and it is the page's own", async ({ browser }) => {
  test.setTimeout(120_000);
  const { ctx, page } = await wall(browser);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const id = await page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const es = new EventSource("/api/realtime");
        es.addEventListener("build", (e) => { es.close(); resolve(JSON.parse((e as MessageEvent<string>).data).id); });
        setTimeout(() => reject(new Error("no build event")), 30_000);
      }),
  );
  const sw = await (await api.get("/sw.js")).text();
  expect(id).toBe(/const CACHE_NAME = '([^']+)'/.exec(sw)![1]);
  // The app's own stream has said the same by now: nothing to update to.
  await page.waitForTimeout(3_000);
  await expect(notice(page)).toHaveCount(0);
  await ctx.close();
});

/** The server as it is after a deploy: the stream names another build. */
async function deployed(page: Page) {
  let streams = 0;
  await page.route("**/api/realtime", (route) => {
    streams++;
    return route.fulfill({
      contentType: "text/event-stream",
      body: 'retry: 3000\n\nevent: build\ndata: {"id":"tiedenwerk-9.9.9-next"}\n\n',
    });
  });
  return () => streams;
}

test("a new build reaches a wall that stays on Home, without a service worker, and waits out the cooldown", async ({ browser }) => {
  test.setTimeout(180_000);
  const { ctx, page } = await wall(browser);
  const streams = await deployed(page);
  await page.clock.install();
  let loads = 0;
  page.on("load", () => loads++);
  // An update twenty minutes ago already reloaded this screen.
  await page.addInitScript(() => {
    if (!localStorage.getItem("pwa-auto-update-last-attempt")) localStorage.setItem("pwa-auto-update-last-attempt", String(Date.now() - 20 * 60_000));
  });
  await page.goto("/", { waitUntil: "load" });
  await expect(page.locator("main").first()).toBeVisible({ timeout: 60_000 });
  await expect(notice(page)).toHaveCount(1, { timeout: 30_000 });
  expect(streams()).toBeGreaterThan(0);
  const before = loads;

  await page.clock.runFor(6 * MIN);
  await page.waitForTimeout(1_000);
  expect(loads, "idle, but the last reload is under half an hour ago").toBe(before);

  await page.clock.runFor(6 * MIN);
  await expect.poll(() => loads, { timeout: 30_000 }).toBeGreaterThan(before);
  await ctx.close();
});

test("with a service worker, a new build makes the browser look for the new one", async ({ browser }) => {
  test.setTimeout(120_000);
  const { ctx, page } = await wall(browser);
  await deployed(page);
  await page.addInitScript(() => {
    const w = window as unknown as { swLooked: number };
    w.swLooked = 0;
    // The new worker is found and installs, and has not finished.
    const reg = Object.assign(new EventTarget(), {
      waiting: null,
      installing: null as EventTarget | null,
      update: async () => { w.swLooked++; reg.installing = new EventTarget(); reg.dispatchEvent(new Event("updatefound")); },
    });
    navigator.serviceWorker.register = async () => reg as unknown as ServiceWorkerRegistration;
    navigator.serviceWorker.getRegistration = async () => reg as unknown as ServiceWorkerRegistration;
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect.poll(() => page.evaluate(() => (window as unknown as { swLooked: number }).swLooked).catch(() => 0), { timeout: 60_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1_000);
  // Not before it is installed: a reload now would land on the old worker.
  await expect(notice(page)).toHaveCount(0);
  await ctx.close();
});

test("the screensaver gets past a first photo that is missing and one that is no picture", async ({ browser }) => {
  test.setTimeout(150_000);
  setting("photo_source", { source: "upload" });
  setting("screensaver", { screensaverTimeout: 4, weatherEffects: false, showForecast: false });
  const { ctx, page } = await wall(browser);
  const asked: string[] = [];
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await page.route(/\/api\/photos\?/, (route) =>
    route.fulfill({
      json: {
        photos: [1, 2, 3].map((n) => ({ id: `p${n}`, url: `/claude-photo/${n}.png`, thumbnailUrl: null, width: 1, height: 1, takenAt: null, uploadedAt: "2026-12-01T10:00:00Z", locationName: null, byteSize: 1 })),
        total: 3,
      },
    }),
  );
  await page.route("**/claude-photo/*", (route) => {
    asked.push(route.request().url());
    if (asked.length === 1) return route.fulfill({ status: 404 });
    if (asked.length === 2) return route.fulfill({ contentType: "image/png", body: "not a picture" });
    return route.fulfill({ contentType: "image/png", body: PNG });
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("html[data-screensaver=true]")).toHaveCount(1, { timeout: 60_000 });
  await expect(page.locator('img[src^="blob:"]').first()).toBeVisible({ timeout: 25_000 });
  expect(asked.length).toBeGreaterThanOrEqual(3);
  await ctx.close();
});
