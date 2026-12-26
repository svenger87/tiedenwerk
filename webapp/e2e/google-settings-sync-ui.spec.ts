import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createOwnFamily, deleteOwnFamilies } from "./helpers/own-family";
import { establishSession } from "./session";
import { dbContainer } from "./whole-database";

/**
 * Settings → Google Calendar says what the sync really does: a calendar just
 * ticked is synced at once, a switched-off automatic sync stands beside
 * "Connected", and a calendar Google refuses is named.
 *
 * Google is not there: its routes and the stored status are stubbed at the
 * page's own requests, in a family of the spec's own.
 */
const familyCode = process.env.FAMILY_CODE;
test.skip(!familyCode, "Set FAMILY_CODE for the local stack");
test.describe.configure({ mode: "serial", timeout: 120_000 });
test.use({ serviceWorkers: "block", locale: "en-GB" });

const DEVICE = "claude-google-settings-sync";
let prefix = "";
let joinCode = "";

test.beforeAll(async ({}, testInfo) => {
  prefix = `e2e-google-settings-sync-${testInfo.project.name}-`;
  joinCode = createOwnFamily(prefix).joinCode;
});

test.afterAll(({}, testInfo) => {
  // This project's own screen only: the others may still be running.
  const device = `${DEVICE}-${testInfo.project.name}`;
  execFileSync("docker", ["exec", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-c",
    `DELETE FROM devices WHERE hardware_id LIKE 'e2e-${device}%' OR hardware_id LIKE '${device}%'`]);
  if (prefix) deleteOwnFamilies(prefix);
});

const CALENDARS = [
  { id: "school@g", name: "Schule", color: "#0ea5e9", primary: false, accessRole: "reader" },
  { id: "club@g", name: "Verein", color: "#16a34a", primary: false, accessRole: "owner" },
];

async function open(page: Page, project: string, status: Record<string, unknown>, sync: { status: number; body: Record<string, unknown> }) {
  const seen = { syncs: 0, saved: [] as string[][] };
  const stored: Record<string, unknown> = {
    access_token: "stored", email: "familie@example.test", enabled_calendars: [], last_sync: new Date().toISOString(), ...status,
  };
  const json = (body: unknown, code = 200) => ({ status: code, contentType: "application/json", body: JSON.stringify(body) });
  await page.route(/\/api\/settings\?.*key=google_calendar/, (r) => r.fulfill(json({ value: stored })));
  await page.route("**/api/google/calendars**", (r) => {
    if (r.request().method() === "GET") return r.fulfill(json({ calendars: CALENDARS }));
    stored.enabled_calendars = r.request().postDataJSON().enabled_calendars;
    seen.saved.push(stored.enabled_calendars as string[]);
    return r.fulfill(json({ success: true }));
  });
  await page.route("**/api/google/sync", (r) => {
    seen.syncs++;
    stored.failed_calendars = (sync.body.failed_calendars as string[]).map((name) => ({ id: name, name }));
    return r.fulfill(json(sync.body, sync.status));
  });
  await establishSession(page, joinCode, `${DEVICE}-${project}`);
  await page.goto("/settings/google", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("familie@example.test")).toBeVisible({ timeout: 60_000 });
  return seen;
}

test("ticking a calendar syncs it, unticking does not", async ({ page }, testInfo) => {
  const seen = await open(page, testInfo.project.name, { auto_sync: true }, { status: 200, body: { created: 3, updated: 0, deleted: 0, failed_calendars: [] } });
  await expect(page.getByText("Automatic sync is off")).toHaveCount(0);
  const school = page.locator("#calendars").getByRole("switch", { name: /Schule/ });
  await school.click();
  await expect.poll(() => seen.syncs, { message: "the tick started a sync" }).toBe(1);
  expect(seen.saved).toEqual([["school@g"]]);
  await school.click();
  await expect.poll(() => seen.saved.length).toBe(2);
  expect(seen.syncs).toBe(1);
});

test("a family with automatic sync off sees that beside Connected, and which calendar failed", async ({ page }, testInfo) => {
  await open(page, testInfo.project.name, { enabled_calendars: ["school@g", "club@g"] }, { status: 200, body: { created: 0, updated: 0, deleted: 0, failed_calendars: ["Schule"] } });
  await expect(page.getByText(/Automatic sync is off/)).toBeVisible();
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect(page.getByText("Not every calendar was synced")).toBeVisible();
  await expect(page.locator("#main-content").getByText("Not synced: Schule. The events shown may be out of date.")).toBeVisible();
  await expect(page.getByText("Synced!")).toHaveCount(0);
  const width = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(width[0]).toBeLessThanOrEqual(width[1]);
});
