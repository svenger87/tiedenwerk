import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createOwnFamily, deleteOwnFamilies } from "./helpers/own-family";
import { establishSession } from "./session";
import { dbContainer } from "./whole-database";

/**
 * The new-event and edit-event dialogs.
 *
 *   - Save and Cancel are on screen as the dialog opens, at every size: they
 *     were the last thing in the scrolling part, below the edge on a phone, a
 *     tablet and a laptop.
 *   - Notes are kept, an event can move to another calendar, and it can
 *     repeat every four weeks.
 *   - A move whose old calendar refuses the delete leaves one event, not two.
 *   - A move the new calendar's provider does not take leaves the original.
 *
 * A family of its own; needs FAMILY_CODE (a running stack).
 */
test.skip(!process.env.FAMILY_CODE, "Set FAMILY_CODE for the local stack");
test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({ serviceWorkers: "block", timezoneId: "Europe/Berlin", locale: "en-GB" });

function psql(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-c", sql],
    { encoding: "utf8" },
  ).trim();
}

const DEVICE = "claude-event-dialog";
let prefix = "";
let joinCode = "";
let dentist = "";
let googleEvent = "";
let haircut = "";

test.beforeAll(({}, testInfo) => {
  prefix = `e2e-event-dialog-${testInfo.project.name}-`;
  const own = createOwnFamily(prefix);
  joinCode = own.joinCode;
  psql(`INSERT INTO settings (family_id, key, value) VALUES ('${own.id}', 'locale', '"en"'), ('${own.id}', 'timezone', '"Europe/Berlin"')`);
  const calendar = (name: string, google = "NULL", caldav = "NULL") =>
    psql(`INSERT INTO calendars (family_id, name, color, google_calendar_id, caldav_url) VALUES ('${own.id}', '${name}', '#0ea5e9', ${google}, ${caldav}) RETURNING id`);
  const event = (cal: string, title: string, google = "NULL") =>
    psql(`INSERT INTO events (calendar_id, title, start_at, end_at, google_event_id)
      VALUES ('${cal}', '${title}', '2027-03-09T08:00:00Z', '2027-03-09T09:00:00Z', ${google}) RETURNING id`);
  const family = calendar("Family");
  calendar("Work");
  dentist = event(family, "Dentist");
  calendar("Nextcloud", "NULL", "'https://dav.invalid/claude/'");
  haircut = event(family, "Haircut");
  googleEvent = event(calendar("Google", "'claude-google@invalid'"), "Swimming", "'claude-google-event'");
});

test.afterAll(({}, testInfo) => {
  psql(`DELETE FROM devices WHERE hardware_id LIKE 'e2e-${DEVICE}-${testInfo.project.name}%' OR hardware_id LIKE '${DEVICE}-${testInfo.project.name}%'`);
  if (prefix) deleteOwnFamilies(prefix);
});

const stored = (title: string) =>
  psql(`SELECT c.name || '|' || coalesce(e.description, '-') || '|' || coalesce(s.rule, '-')
    FROM events e JOIN calendars c ON c.id = e.calendar_id JOIN families f ON f.id = c.family_id
    LEFT JOIN event_series s ON s.id = e.series_id
    WHERE f.name LIKE '${prefix}%' AND e.title = '${title}' ORDER BY e.start_at`).split("\n").filter(Boolean);

async function open(page: Page, project: string, path: string) {
  await establishSession(page, joinCode, `${DEVICE}-${project}`);
  await page.goto(path, { waitUntil: "domcontentloaded" });
}

async function openEdit(page: Page, project: string, id: string) {
  await open(page, project, `/calendar?event=${id}`);
  await page.locator("[data-event-sheet]").getByRole("button", { name: "Edit" }).click({ timeout: 60_000 });
  const form = page.locator("[data-edit-sheet]");
  await expect(form).toBeVisible();
  return form;
}

const SIZES = [
  [390, 844],
  [844, 390],
  [1180, 820],
  [1366, 768],
  [1080, 1920],
] as const;

for (const kind of ["add", "edit"] as const) {
  test(`${kind}: Save and Cancel are on screen as the dialog opens, at every size`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    if (kind === "edit") await openEdit(page, testInfo.project.name, dentist);
    else {
      await open(page, testInfo.project.name, "/calendar?date=2027-03-09");
      await page.getByRole("button", { name: "New event", exact: true }).first().click({ timeout: 60_000 });
    }
    const form = page.locator(`[data-${kind}-sheet]`);
    const save = form.getByRole("button", { name: kind === "add" ? "Create event" : "Save" });
    await expect(save).toBeVisible();
    for (const [width, height] of SIZES) {
      const at = `${width}x${height}`;
      await page.setViewportSize({ width, height });
      await form.locator("[data-form-fields]").evaluate((el) => el.scrollTo(0, 0));
      for (const button of [save, form.getByRole("button", { name: "Cancel" })]) await expect(button, at).toBeInViewport({ ratio: 1 });
      // The box ends its opening animation before it is measured.
      await expect
        .poll(async () => {
          const box = (await form.boundingBox())!;
          return width < 640 ? Math.abs(box.y + box.height - height) : Math.abs(box.x + box.width / 2 - width / 2);
        }, { message: `${at}: at the bottom of a phone, centred elsewhere` })
        .toBeLessThan(2);
      const fields = form.locator("[data-form-fields]");
      expect(await fields.evaluate((el) => el.scrollWidth <= el.clientWidth), `${at}: nothing sticks out sideways`).toBe(true);
      await testInfo.attach(`${kind}-${at}`, { body: await page.screenshot(), contentType: "image/png" });
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${testInfo.project.name}-${kind}-${at}.png` });
      // The last field scrolls clear of the footer.
      const last = form.locator("textarea");
      await last.scrollIntoViewIfNeeded();
      const [field, footer] = [(await last.boundingBox())!, (await save.boundingBox())!];
      expect(field.y + field.height, `${at}: the notes end above the footer`).toBeLessThanOrEqual(footer.y);
    }
  });
}

test("a new event keeps its notes and repeats every four weeks", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await open(page, testInfo.project.name, "/calendar?date=2027-03-09");
  await page.getByRole("button", { name: "New event", exact: true }).first().click({ timeout: 60_000 });
  const form = page.locator("[data-add-sheet]");
  await form.locator("#title").fill("Physio");
  await form.locator("#add-repeat").click();
  await page.getByRole("option", { name: "Other interval" }).click();
  await form.locator("#add-repeat-every").fill("");
  await form.locator("#description").fill("Bring the referral");
  await form.getByRole("button", { name: "Create event" }).click();
  await expect(page.getByText("Enter a whole number from 1 to 99")).toBeVisible();
  await form.locator("#add-repeat-every").fill("4");
  await form.getByRole("button", { name: "Create event" }).click();
  await expect(form).toBeHidden({ timeout: 15_000 });
  expect(stored("Physio")[0]).toBe("Family|Bring the referral|FREQ=WEEKLY;INTERVAL=4");
});

test("editing adds notes and moves the event to another calendar", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const form = await openEdit(page, testInfo.project.name, dentist);
  await form.locator("#edit-description").fill("Bring the vaccination card");
  await form.locator("#edit-calendar").click();
  await page.getByRole("option", { name: "Work" }).click();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden({ timeout: 15_000 });
  expect(stored("Dentist")).toEqual(["Work|Bring the vaccination card|-"]);
});

test("a move the old calendar refuses leaves the event where it was, once", async ({ page }, testInfo) => {
  let refused = 0;
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.route("**/api/google/events", (route) => {
    refused++;
    return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
  });
  const form = await openEdit(page, testInfo.project.name, googleEvent);
  await form.locator("#edit-calendar").click();
  await page.getByRole("option", { name: "Work" }).click();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Could not delete the event on Google Calendar")).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => stored("Swimming")).toEqual(["Google|-|-"]);
  expect(refused).toBeGreaterThan(0);
  await expect(form).toBeVisible();
});

for (const { provider, calendar, message } of [
  { provider: "google", calendar: "Google", message: "Event not moved: Google Calendar did not accept it" },
  { provider: "caldav", calendar: "Nextcloud", message: "Event not moved: the CalDAV server did not accept it" },
]) {
  test(`a move ${provider} does not take leaves the event where it was, once`, async ({ page }, testInfo) => {
    const calls: string[] = [];
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.route(`**/api/${provider}/events`, (route) => {
      calls.push(route.request().method());
      return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
    });
    const form = await openEdit(page, testInfo.project.name, haircut);
    await form.locator("#edit-calendar").click();
    await page.getByRole("option", { name: calendar }).click();
    await form.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(message)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Failed to update event")).toBeVisible({ timeout: 15_000 });
    expect(stored("Haircut")).toEqual(["Family|-|-"]);
    expect(psql(`SELECT count(*) FROM events WHERE id = '${haircut}'`), "the original, not a copy").toBe("1");
    expect(calls).toContain("POST");
    await expect(form).toBeVisible();
  });
}
