import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { establishSession } from "./session";
import { dbContainer } from "./whole-database";
import { flakyLink, type FlakyLink } from "./helpers/flaky-link";

/**
 * The shopping app in a shop, in a real browser over a line that breaks: the
 * reception drops with the list open, the server is out of reach while the
 * phone says it is online, an answer gets lost, the app is closed and opened
 * again. What was ticked and added has to be on the screen all the way
 * through and in the database once, without anybody pressing "Sync now".
 *
 * The line is a TCP relay (helpers/flaky-link.ts), so the service worker is
 * in the picture as it is on a phone. Only psql and the app, in a family of
 * its own, `claude-offline-shopping`, removed afterwards.
 */

test.skip(!process.env.FAMILY_CODE, "needs FAMILY_CODE: a running stack");
// One family for the file: one test at a time.
test.describe.configure({ mode: "default" });

const FAMILY = "c1a0de00-0903-4000-8000-00000000f001";
const JOIN_CODE = "CLAUDEOFFL";
const DEVICE = "claude-offline-shopping";

function psql(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-v", "ON_ERROR_STOP=1"],
    { input: sql, encoding: "utf8" },
  ).trim();
}

function purge() {
  psql(`SELECT set_config('kinboard.hard_delete', 'on', false);
    DELETE FROM devices WHERE family_id = '${FAMILY}';
    DELETE FROM shopping_items WHERE family_id = '${FAMILY}';
    DELETE FROM settings WHERE family_id = '${FAMILY}';
    DELETE FROM families WHERE id = '${FAMILY}';`);
}

/** The list as the database has it: `name|ticked`, one entry per row. */
const rows = () =>
  psql(`SELECT name || '|' || coalesce(checked, false) FROM shopping_items WHERE family_id = '${FAMILY}'`)
    .split("\n")
    .filter(Boolean)
    .sort();

let link: FlakyLink;
let context: BrowserContext;

test.beforeAll(() => {
  purge();
  psql(`INSERT INTO families (id, name, join_code, setup_completed) VALUES ('${FAMILY}', 'claude-offline-shopping', '${JOIN_CODE}', true);
    INSERT INTO settings (family_id, key, value) VALUES ('${FAMILY}', 'locale', '"de"'),
      ('${FAMILY}', 'widget_visibility', '{"shopping": true}');`);
});
test.afterAll(() => {
  purge();
  expect(psql(`SELECT count(*) FROM families WHERE id = '${FAMILY}'`)).toBe("0");
});

test.beforeEach(async ({ baseURL }) => {
  test.setTimeout(240_000);
  psql(`DELETE FROM shopping_items WHERE family_id = '${FAMILY}';
    INSERT INTO shopping_items (family_id, name, category, checked, created_at) VALUES
      ('${FAMILY}', 'Milch', 'milchprodukte', false, now() - interval '3 min'),
      ('${FAMILY}', 'Gouda', 'milchprodukte', false, now() - interval '2 min'),
      ('${FAMILY}', 'Äpfel', 'obst_gemuese', false, now() - interval '1 min');`);
  link = await flakyLink(baseURL!);
});
test.afterEach(async () => {
  await context?.close();
  await link?.close();
});

/**
 * `realRadio`: the browser's own offline switch, events included (Chromium).
 * Otherwise the page is told what the phone would say: headless WebKit on
 * Linux answers navigator.onLine = false whatever the network does, and the
 * switch also cuts the channel `next dev` needs to load a page.
 */
async function phone(browser: Browser, { serviceWorkers = "allow" as "allow" | "block", realRadio = false } = {}): Promise<Page> {
  context = await browser.newContext({
    baseURL: link.url,
    viewport: { width: 390, height: 844 },
    locale: "de-DE",
    timezoneId: "Europe/Berlin",
    serviceWorkers,
  });
  if (!realRadio) {
    await context.addInitScript(() =>
      Object.defineProperty(Navigator.prototype, "onLine", {
        get: () => localStorage.getItem("e2e-offline") === null,
        configurable: true,
      }),
    );
  }
  return context.newPage();
}

async function reception(page: Page, on: boolean) {
  link.set(on ? "pass" : "cut");
  await page.evaluate((online) => {
    if (online) localStorage.removeItem("e2e-offline");
    else localStorage.setItem("e2e-offline", "1");
    window.dispatchEvent(new Event(online ? "online" : "offline"));
  }, on);
}

async function open(page: Page) {
  // The app replaces its own address shortly after a load, and WebKit then
  // calls the test's navigation interrupted: ask once more.
  await expect(async () => void (await page.goto("/einkaufen", { waitUntil: "commit" }))).toPass({ timeout: 60_000 });
}
const todo = (page: Page, name: string) => page.getByRole("button", { name: `${name} abhaken` });
const done = (page: Page, name: string) => page.getByTestId("einkaufen-done").getByTestId("einkaufen-item").filter({ hasText: name });
const banner = (page: Page) => page.getByTestId("einkaufen-header");

async function add(page: Page, name: string) {
  const field = page.getByRole("combobox");
  await field.fill(name);
  await field.press("Escape");
  await page.getByRole("button", { name: "Artikel hinzufügen" }).click();
  await expect(todo(page, name)).toBeVisible({ timeout: 10_000 });
  // Cleared once the change is sent or given up on, 5 s at most.
  await expect(field).toHaveValue("", { timeout: 15_000 });
}

/** Signed in, the list on screen, and the app kept by the service worker as on a phone that used it before. */
async function openList(page: Page, { worker = true } = {}) {
  await establishSession(page, JOIN_CODE, DEVICE);
  await open(page);
  await expect(todo(page, "Milch")).toBeVisible({ timeout: 120_000 });
  if (worker) await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 60_000 });
  await open(page);
  await expect(todo(page, "Milch")).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(4_000); // the scripts it asked for are in the cache (and a dev server has stopped compiling)
}

test("the browser goes offline with the list open: a tick shows, a new item clears the field, both go out with the network", async ({ browser, browserName }) => {
  test.skip(browserName === "webkit", "headless WebKit has no offline switch that fires the events; the next test covers it");
  const page = await phone(browser, { realRadio: true });
  await openList(page, { worker: false });
  await context.setOffline(true);
  await expect(banner(page)).toContainText("Offline – Änderungen werden lokal gespeichert");
  await todo(page, "Milch").click();
  await expect(done(page, "Milch")).toBeVisible({ timeout: 2_000 });
  await add(page, "Brot");
  expect(rows()).toEqual(["Gouda|false", "Milch|false", "Äpfel|false"]);
  await context.setOffline(false);
  await expect.poll(rows, { timeout: 60_000 }).toEqual(["Brot|false", "Gouda|false", "Milch|true", "Äpfel|false"]);
  await expect(done(page, "Milch")).toBeVisible();
});

test("reception drops with the list open: ticks and new items stay, survive a reload, and go out when the app is opened again", async ({ browser }) => {
  let page = await phone(browser);
  await openList(page);
  await reception(page, false);
  await expect(banner(page)).toContainText("Offline – Änderungen werden lokal gespeichert");

  await todo(page, "Milch").click();
  await expect(done(page, "Milch")).toBeVisible({ timeout: 5_000 });
  await add(page, "Brot");
  // A tick on an item the server has never seen.
  await todo(page, "Brot").click();
  await expect(done(page, "Brot")).toBeVisible();
  expect(rows()).toEqual(["Gouda|false", "Milch|false", "Äpfel|false"]);

  await page.reload({ waitUntil: "commit" });
  await expect(done(page, "Milch")).toBeVisible({ timeout: 60_000 });
  await expect(done(page, "Brot")).toBeVisible();

  // Closed in the shop, opened again at home: nobody touches the banner.
  await page.evaluate(() => localStorage.removeItem("e2e-offline"));
  await page.close();
  link.set("pass");
  page = await context.newPage();
  await open(page);
  await expect.poll(rows, { timeout: 60_000 }).toEqual(["Brot|true", "Gouda|false", "Milch|true", "Äpfel|false"]);
  await expect(done(page, "Milch")).toBeVisible();
  await expect(done(page, "Brot")).toHaveCount(1);
  await expect(banner(page)).not.toContainText("Synchronisation");
});

test("the phone is online but the server does not answer: changes are kept, and sent once it does", async ({ browser }) => {
  const page = await phone(browser);
  await openList(page);
  link.set("hang");

  await todo(page, "Milch").click();
  await expect(done(page, "Milch")).toBeVisible({ timeout: 2_000 });
  await expect(banner(page)).toContainText("Server nicht erreichbar", { timeout: 20_000 });
  await expect(done(page, "Milch")).toBeVisible();
  await add(page, "Brot");
  await page.getByRole("button", { name: "Gouda entfernen" }).click();
  await expect(todo(page, "Gouda")).toHaveCount(0);
  expect(rows()).toEqual(["Gouda|false", "Milch|false", "Äpfel|false"]);

  link.set("pass");
  await expect.poll(rows, { timeout: 60_000 }).toEqual(["Brot|false", "Milch|true", "Äpfel|false"]);
  await expect(banner(page)).not.toContainText("Server nicht erreichbar");
  await expect(done(page, "Milch")).toBeVisible();
});

test("the app opens with its list while the server does not answer", async ({ browser }) => {
  let page = await phone(browser);
  await openList(page);
  await page.close();
  link.set("hang");
  page = await context.newPage();
  await open(page);
  // 5 s for the page, 3 s for the check of the family. It used to be a blank
  // screen, then a skeleton, for as long as the browser cared to wait.
  await expect(todo(page, "Milch")).toBeVisible({ timeout: 20_000 });
  await todo(page, "Milch").click();
  await expect(done(page, "Milch")).toBeVisible({ timeout: 2_000 });
  link.set("pass");
  await expect.poll(rows, { timeout: 60_000 }).toEqual(["Gouda|false", "Milch|true", "Äpfel|false"]);
});

test("an item whose answer was lost is on the list once", async ({ browser }) => {
  const page = await phone(browser);
  await openList(page);
  link.set("swallow");
  await add(page, "Butter");
  await expect.poll(rows, { timeout: 15_000 }).toContain("Butter|false"); // it did arrive
  await todo(page, "Butter").click();
  await expect(done(page, "Butter")).toBeVisible();

  link.set("pass");
  await expect.poll(rows, { timeout: 60_000 }).toEqual(["Butter|true", "Gouda|false", "Milch|false", "Äpfel|false"]);
  await expect(done(page, "Butter")).toHaveCount(1);
});

test("a delete can be undone, in reach of the server and out of it", async ({ browser }) => {
  const page = await phone(browser, { serviceWorkers: "block" });
  await openList(page, { worker: false });
  const undo = page.getByRole("button", { name: "Rückgängig" });

  await page.getByRole("button", { name: "Milch entfernen" }).click();
  await expect.poll(rows).toEqual(["Gouda|false", "Äpfel|false"]);
  await undo.click();
  await expect.poll(rows).toEqual(["Gouda|false", "Milch|false", "Äpfel|false"]);
  await expect(todo(page, "Milch")).toBeVisible();
  await expect(undo).toHaveCount(0);

  link.set("hang");
  await page.getByRole("button", { name: "Gouda entfernen" }).click();
  await expect(todo(page, "Gouda")).toHaveCount(0);
  await undo.click({ timeout: 15_000 });
  await expect(todo(page, "Gouda")).toBeVisible({ timeout: 10_000 });
  link.set("pass");
  await expect(banner(page)).not.toContainText("Server nicht erreichbar", { timeout: 60_000 });
  await expect.poll(rows, { timeout: 30_000 }).toEqual(["Gouda|false", "Milch|false", "Äpfel|false"]);
  await expect(todo(page, "Gouda")).toHaveCount(1);
});

test("a change the server keeps refusing stays visible, is named, and can be discarded", async ({ browser }) => {
  const page = await phone(browser, { serviceWorkers: "block" });
  await openList(page, { worker: false });
  let refused = 0;
  await page.route("**/rest/v1/shopping_items?*", (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    refused++;
    return route.fulfill({ status: 400, json: { message: "refused", code: "22000", details: null, hint: null } });
  });

  await reception(page, false);
  await expect(banner(page)).toContainText("Offline");
  await todo(page, "Milch").click();
  await expect(done(page, "Milch")).toBeVisible({ timeout: 5_000 });
  await reception(page, true);

  await expect(banner(page)).toContainText("Milch", { timeout: 40_000 });
  expect(refused).toBe(3);
  // The list was fetched again meanwhile; the change is still shown.
  await expect(done(page, "Milch")).toBeVisible();
  await banner(page).getByRole("button", { name: "Verwerfen" }).click();
  await expect(todo(page, "Milch")).toBeVisible();
  await expect(banner(page)).not.toContainText("Verwerfen");
  expect(rows()).toContain("Milch|false");
});

test("a tick the server refuses while online is undone and said", async ({ browser }) => {
  const page = await phone(browser, { serviceWorkers: "block" });
  await openList(page, { worker: false });
  let refused = 0;
  await page.route("**/rest/v1/shopping_items?*", (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    refused++;
    return route.fulfill({ status: 400, json: { message: "refused", code: "22000", details: null, hint: null } });
  });
  await todo(page, "Milch").click();
  await expect(page.locator("[data-sonner-toast]")).toBeVisible({ timeout: 10_000 });
  await expect(todo(page, "Milch")).toBeVisible();
  expect(refused).toBe(1);
});

test("a newer change that arrives is not undone by an older one that had failed", async ({ browser }) => {
  const page = await phone(browser, { serviceWorkers: "block" });
  await openList(page, { worker: false });
  let refused = 0;
  await page.route("**/rest/v1/shopping_items?*", (route) => {
    if (route.request().method() !== "PATCH" || route.request().postDataJSON().checked !== true) return route.fallback();
    refused++;
    return route.fulfill({ status: 400, json: { message: "refused", code: "22000", details: null, hint: null } });
  });
  await reception(page, false);
  await expect(banner(page)).toContainText("Offline");
  await todo(page, "Milch").click();
  await expect(done(page, "Milch")).toBeVisible({ timeout: 5_000 });
  await reception(page, true);
  await expect(banner(page)).toContainText("Milch", { timeout: 40_000 });
  expect(refused).toBe(3);

  // Marks the row, so the arrival of the untick can be seen in the database.
  psql(`UPDATE shopping_items SET checked = true WHERE family_id = '${FAMILY}' AND name = 'Milch'`);
  await done(page, "Milch").getByRole("button", { name: /Milch/ }).first().click();
  await expect.poll(rows, { timeout: 30_000 }).toContain("Milch|false");
  await expect(banner(page)).not.toContainText("Verwerfen", { timeout: 10_000 });
  await expect(todo(page, "Milch")).toBeVisible();
  await page.waitForTimeout(2_000); // the list has been fetched again
  await expect(todo(page, "Milch")).toBeVisible();
  expect(refused).toBe(3);
});

test("Home shows the changes that are still waiting, and a tick there waits with them", async ({ browser }) => {
  const page = await phone(browser, { serviceWorkers: "block" });
  await openList(page, { worker: false });
  let held = 0;
  // Only changes get no answer, so that Home itself can be opened.
  await page.route("**/rest/v1/shopping_items*", (route) => {
    if (route.request().method() === "GET") return route.fallback();
    held++;
    return route.abort();
  });
  await todo(page, "Milch").click();
  await expect(done(page, "Milch")).toBeVisible({ timeout: 5_000 });
  await add(page, "Brot");

  await expect(async () => void (await page.goto("/", { waitUntil: "commit" }))).toPass({ timeout: 60_000 });
  const onHome = (name: string) => page.locator("main").getByRole("checkbox", { name });
  await expect(onHome("Gouda")).toBeVisible({ timeout: 120_000 });
  await expect(onHome("Brot")).toBeVisible();
  await expect(onHome("Milch")).toHaveCount(0);
  await page.locator("main").getByText("Brot", { exact: true }).click(); // the box itself is visually hidden
  await expect(onHome("Brot")).toHaveCount(0);
  expect(held).toBeGreaterThan(1);
  expect(rows()).toEqual(["Gouda|false", "Milch|false", "Äpfel|false"]);

  await page.unroute("**/rest/v1/shopping_items*");
  await expect.poll(rows, { timeout: 90_000 }).toEqual(["Brot|true", "Gouda|false", "Milch|true", "Äpfel|false"]);
  await expect(onHome("Brot")).toHaveCount(0);
  await expect(onHome("Gouda")).toBeVisible();
});
