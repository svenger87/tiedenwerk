import { test, expect, request as pwRequest, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { postJoin } from "./session";
import { psql, psqlRow, sqlText } from "./helpers/assistant-connect";

/**
 * The screensaver starts on its own on a wall screen (#888): after the idle
 * timeout with no presence sensor, and after the sensor reports nobody there.
 * The preview from Settings kept working throughout, which is why this needs
 * its own check. In a family of its own, removed afterwards. FAMILY_CODE says
 * there is a stack (e2e.yml sets it).
 */

test.skip(!process.env.FAMILY_CODE, "needs FAMILY_CODE and a running stack");
test.describe.configure({ mode: "serial" });

const BASE = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
const P = "claude-saverauto-";
const SIZE = { width: 1280, height: 800 };

let famId = "";
let code = "";
let familyJson: Record<string, unknown>;
let api: APIRequestContext;
let device: { id: string } & Record<string, unknown>;

function purge(ids: string[]) {
  for (const id of ids.filter(Boolean)) {
    psql(`DELETE FROM devices WHERE family_id = ${sqlText(id)}`);
    psql(`DELETE FROM settings WHERE family_id = ${sqlText(id)}`);
    psql(`DELETE FROM families WHERE id = ${sqlText(id)}`);
  }
}

function saverSettings(value: Record<string, unknown>) {
  psql(`DELETE FROM settings WHERE family_id = '${famId}' AND key = 'screensaver'`);
  psql(`INSERT INTO settings (family_id, key, value) VALUES ('${famId}', 'screensaver', '${JSON.stringify(value)}'::jsonb)`);
}

async function screen(browser: Browser, presenceSensor: boolean): Promise<{ ctx: BrowserContext; page: Page }> {
  psql(`UPDATE devices SET is_kiosk = true, has_presence_sensor = ${presenceSensor} WHERE id = '${device.id}'`);
  const ctx = await browser.newContext({
    viewport: SIZE,
    serviceWorkers: "block",
    reducedMotion: "reduce",
    storageState: await api.storageState(),
  });
  await ctx.addCookies([
    {
      name: "tiedenwerk-family",
      value: encodeURIComponent(
        JSON.stringify({ state: { family: familyJson, device: { ...device, is_kiosk: true, has_presence_sensor: presenceSensor } }, version: 0 }),
      ),
      url: BASE,
    },
  ]);
  const page = await ctx.newPage();
  await page.goto("/", { waitUntil: "domcontentloaded" });
  // The dashboard is up, and nothing has been touched since.
  await expect(page.locator("main").first()).toBeVisible({ timeout: 60_000 });
  return { ctx, page };
}

const saverUp = (page: Page) => page.locator("html[data-screensaver=true]");

test.beforeAll(async () => {
  test.setTimeout(90_000);
  purge(psql(`SELECT string_agg(id::text, ',') FROM families WHERE name LIKE '${P}%'`).split(","));
  code = `CA${randomBytes(4).toString("hex").toUpperCase()}`;
  famId = psqlRow(`INSERT INTO families (name, join_code, setup_completed) VALUES ('${P}family', '${code}', true) RETURNING id`);
  api = await pwRequest.newContext({ baseURL: BASE });
  const res = await postJoin(api, { joinCode: code, hardwareId: `${P}wall-${Date.now()}`, deviceName: `${P}wall` });
  expect(res.ok(), await res.text()).toBe(true);
  const body = (await res.json()) as { family: Record<string, unknown>; device: { id: string } & Record<string, unknown> };
  familyJson = body.family;
  device = body.device;
});

test.afterAll(async () => {
  purge([famId]);
  await api?.dispose();
  expect(psql(`SELECT count(*) FROM families WHERE name LIKE '${P}%'`)).toBe("0");
  expect(psql(`SELECT count(*) FROM devices WHERE hardware_id LIKE '${P}%'`)).toBe("0");
});

test("with no presence sensor, the screensaver starts after the idle timeout", async ({ browser }) => {
  test.setTimeout(120_000);
  saverSettings({ screensaverTimeout: 4, weatherEffects: false, showForecast: false });
  const { ctx, page } = await screen(browser, false);
  await expect(saverUp(page)).toHaveCount(1, { timeout: 45_000 });
  await ctx.close();
});

test("a presence sensor reporting nobody there, the way the sensors report, starts the screensaver", async ({ browser }) => {
  test.setTimeout(150_000);
  // An idle timeout of an hour: only the sensor can start it, after its 30 s.
  saverSettings({ screensaverTimeout: 3600, presenceTimeout: 30, weatherEffects: false, showForecast: false });
  const { ctx, page } = await screen(browser, true);
  // The sensor scripts and the desktop app send a change at once and the same
  // state again every 15 s (REPORT_EVERY, #737); /api/presence called a report
  // older than 10 s stale, so the screen fell back to its idle timer for five
  // seconds of every fifteen, and each switch started both countdowns again.
  const report = async (presence: boolean) => {
    const r = await ctx.request.post("/api/presence", { data: { device_id: device.id, presence, distance: 0 } });
    expect(r.status(), await r.text()).toBe(200);
  };
  await report(true);
  await page.waitForTimeout(5_000);
  await expect(saverUp(page), "somebody is there: no screensaver").toHaveCount(0);
  const absentAt = Date.now();
  let up = false;
  while (!up && Date.now() - absentAt < 75_000) {
    await report(false);
    for (let i = 0; i < 15 && !up; i++) {
      await page.waitForTimeout(1_000);
      up = (await saverUp(page).count()) === 1;
    }
  }
  expect(up, "the screensaver came up after the sensor reported nobody for 30 s").toBe(true);
  // From the POST, not from when the screen heard it (its next 3 s poll): a
  // loose bound in the safe direction, 26-29 s after the screen knew.
  const after = Math.round((Date.now() - absentAt) / 1000);
  expect(after, "seconds from POSTing the first \"nobody\" to the screensaver (the screen hears it up to 3 s later)").toBeGreaterThanOrEqual(29);
  // Somebody comes back: the next report wakes the screen.
  await report(true);
  await expect(saverUp(page)).toHaveCount(0, { timeout: 10_000 });
  await ctx.close();
});
