import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "child_process";
import { randomBytes } from "crypto";
import { establishSession } from "./session";
import { dbContainer } from "./whole-database";

/**
 * The bell-time dialog in Settings → Stundenplan, per child (migration 126).
 *
 *   - "Eigene Zeiten" saves the child's own list on the child, never the
 *     family's: her lessons move, her brother's do not.
 *   - "Wie die ganze Familie" clears her own list and puts her lessons back on
 *     the family's times, without writing an unchanged family list.
 *   - The family's list, changed, moves every child who follows it.
 *   - A row with a cleared time is refused, and nothing is saved.
 *   - A lesson in a period the list has no bell time for keeps a row in the
 *     grid, so it can still be seen and removed.
 *
 * Writing the family's list when "own" is selected would move every child's
 * lessons; each test reads both children's lessons back from the database.
 * A throwaway family; run with --project=desktop and --project=webkit. Needs
 * FAMILY_CODE (a running stack).
 */
const familyCode = process.env.FAMILY_CODE;
test.skip(!familyCode, "Set FAMILY_CODE for the local stack");

test.use({ serviceWorkers: "block", timezoneId: "Europe/Berlin" });
test.describe.configure({ mode: "serial", timeout: 120_000 });

let P = "";
const DEVICE = () => `claude-schedbells-${P.split("-").at(-2)}-`;

function psql(sql: string, user = "postgres"): string {
  return execFileSync("docker", ["exec", "-i", dbContainer(), "psql", "-U", user, "-d", "postgres", "-tA", "-q", "-c", sql], {
    encoding: "utf8",
  }).trim();
}
const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;

let familyId = "";
let joinCode = "";
let mira = "";
let jonas = "";

const DAY = [
  { period: 1, start: "08:00", end: "08:45", subject: "Deutsch" },
  { period: 2, start: "08:50", end: "09:35", subject: "Sport" },
];

/** "08:00-08:45,08:50-09:35" for a child's Tuesday. */
const times = (person: string) =>
  psql(`SELECT string_agg((s ->> 'start') || '-' || (s ->> 'end'), ',' ORDER BY (s ->> 'period')::int)
          FROM schedules sc, jsonb_array_elements(sc.time_slots) s WHERE sc.person_id = '${person}' AND sc.day_of_week = 2`);
const own = (person: string) => psql(`SELECT coalesce(schedule_periods::text, 'null') FROM people WHERE id = '${person}'`);
const familyList = () =>
  psql(`SELECT coalesce((SELECT value::text FROM settings WHERE family_id = '${familyId}' AND key = 'schedule_periods'), 'none')`);

function purge() {
  const stale = psql(`SELECT string_agg(id::text, ',') FROM families WHERE name LIKE '${P}%'`);
  for (const id of stale.split(",").filter(Boolean)) {
    psql(`DELETE FROM schedules WHERE family_id = '${id}'`);
    psql(`SET kinboard.hard_delete = 'on'; DELETE FROM subjects WHERE family_id = '${id}'`);
    psql(`SET kinboard.hard_delete = 'on'; DELETE FROM people WHERE family_id = '${id}'`);
    psql(`DELETE FROM families WHERE id = '${id}'`, "supabase_admin");
  }
  psql(`DELETE FROM devices WHERE hardware_id LIKE 'e2e-${DEVICE()}%'`);
}

test.beforeAll(({}, testInfo) => {
  P = `e2e-claude-schedbells-${testInfo.project.name}-`;
  purge();
  joinCode = `SB${randomBytes(4).toString("hex").toUpperCase()}`;
  familyId = psql(
    `INSERT INTO families (name, join_code, setup_completed) VALUES ('${P}family', '${joinCode}', true) RETURNING id`,
  );
  psql(`INSERT INTO settings (family_id, key, value) VALUES ('${familyId}', 'locale', '"de"'::jsonb)`);
  mira = psql(`INSERT INTO people (family_id, name, color, is_child) VALUES ('${familyId}', 'claude-Mira', '#a855f7', true) RETURNING id`);
  jonas = psql(`INSERT INTO people (family_id, name, color, is_child) VALUES ('${familyId}', 'claude-Jonas', '#3b82f6', true) RETURNING id`);
  psql(`INSERT INTO schedules (family_id, person_id, day_of_week, time_slots) VALUES
    ('${familyId}', '${mira}', 2, ${quote(JSON.stringify(DAY))}::jsonb),
    ('${familyId}', '${jonas}', 2, ${quote(JSON.stringify(DAY))}::jsonb)`);
  psql(`INSERT INTO subjects (family_id, name, color, icon) VALUES
    ('${familyId}', 'Deutsch', '#ef4444', 'BookOpen'), ('${familyId}', 'Sport', '#22c55e', 'Dumbbell')`);
});

test.afterAll(() => {
  if (!familyId) return;
  purge();
  expect(psql(`SELECT count(*) FROM families WHERE name LIKE '${P}%'`)).toBe("0");
});

async function open(page: Page, device: string, child: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const base = test.info().project.use.baseURL ?? process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
  await establishSession(page, joinCode, `${DEVICE()}${device}`);
  await page.context().addCookies([{ name: "NEXT_LOCALE", value: "de", url: base }]);
  await page.goto(`/settings/schedule?child=${child}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("[data-bell-times]")).toBeVisible({ timeout: 60_000 });
}

async function openDialog(page: Page) {
  await page.getByRole("button", { name: "Klingelzeiten", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

const field = (page: Page, num: number, which: 0 | 1) =>
  page.getByRole("dialog").locator(`[data-period-edit="${num}"] input`).nth(which);

test("own times move only this child's lessons; back to the family's puts them back", async ({ page }) => {
  await open(page, "own", mira);
  await expect(page.locator("[data-bell-times]")).toHaveAttribute("data-bell-times", "family");

  let dialog = await openDialog(page);
  await dialog.locator('[data-periods-source="own"]').click();
  await field(page, 2, 0).fill("08:55");
  await field(page, 2, 1).fill("09:40");
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });

  expect(times(mira)).toBe("08:00-08:45,08:55-09:40");
  expect(times(jonas)).toBe("08:00-08:45,08:50-09:35");
  expect(own(mira)).toContain('"start": "08:55"');
  expect(own(jonas)).toBe("null");
  expect(familyList()).toBe("none");
  await expect(page.locator("[data-bell-times]")).toHaveAttribute("data-bell-times", "own");

  dialog = await openDialog(page);
  await expect(field(page, 2, 0)).toHaveValue("08:55");
  await dialog.locator('[data-periods-source="family"]').click();
  await expect(field(page, 2, 0)).toHaveValue("08:50");
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });

  expect(own(mira)).toBe("null");
  expect(times(mira)).toBe("08:00-08:45,08:50-09:35");
  // The family's list was not changed, so it was not written.
  expect(familyList()).toBe("none");
  await expect(page.locator("[data-bell-times]")).toHaveAttribute("data-bell-times", "family");
});

test("the family's list moves every child who follows it", async ({ page }) => {
  await open(page, "family", jonas);
  const dialog = await openDialog(page);
  await expect(dialog.locator('[data-periods-source="family"]')).toHaveAttribute("data-state", "on");
  await field(page, 1, 0).fill("08:05");
  await field(page, 1, 1).fill("08:50");
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });

  expect(familyList()).toContain('"start": "08:05"');
  expect(times(jonas)).toBe("08:05-08:50,08:50-09:35");
  expect(times(mira)).toBe("08:05-08:50,08:50-09:35");
  expect(own(jonas)).toBe("null");
});

test("a row with a cleared time is refused and nothing is saved", async ({ page }) => {
  await open(page, "cleared", mira);
  const before = times(mira);
  const dialog = await openDialog(page);
  await dialog.locator('[data-periods-source="own"]').click();
  await field(page, 1, 0).fill("");
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Jede Stunde braucht eine Anfangs- und eine Endzeit.")).toBeVisible();
  await expect(dialog).toBeVisible();
  expect(own(mira)).toBe("null");
  expect(times(mira)).toBe(before);
});

test("a lesson in a period without a bell time keeps its row in the grid", async ({ page }) => {
  // A 9. Stunde from Mira's own list, after she went back to the family's.
  psql(`UPDATE schedules SET time_slots = time_slots || '[{"period":9,"start":"07:10","end":"07:55","subject":"Chor"}]'::jsonb
         WHERE person_id = '${mira}' AND day_of_week = 2`);
  await open(page, "orphan", mira);
  const row = page.locator('[data-period-row="9"]');
  await expect(row).toBeVisible();
  await expect(row).toContainText("ohne Klingelzeit");
  await expect(row).toContainText("Chor");
  // It is the first row: it rings before the 1st.
  await expect(page.locator("[data-period-row]").first()).toHaveAttribute("data-period-row", "9");
});
