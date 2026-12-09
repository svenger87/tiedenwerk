import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { establishSession } from "./session";
import { dbContainer } from "./whole-database";

/**
 * The redesigned birthdays page (/birthdays) against a live stack, in a
 * family of its own (`claude-bdays`), removed afterwards:
 *
 *   - one list in date order: last week's birthday is last, not first under
 *     "Weitere";
 *   - a family member's birth date shows without an entry of its own, and a
 *     member with an entry for the same birthday shows once;
 *   - every birthday opens a sheet; an entered one can be edited and deleted
 *     there (today's had no delete anywhere), a member's leads to Settings;
 *   - Add after closing an edit with Esc starts empty (it was filled with the
 *     edited birthday, and saving made a duplicate);
 *   - a two-digit year is refused at the field, not by the database;
 *   - the calendar shows birthdays behind its "Geburtstage" chip.
 */

test.skip(!process.env.FAMILY_CODE, "needs FAMILY_CODE: a running stack");
test.use({ serviceWorkers: "block" });

const ID = (n: string) => `c1a0de00-b0d0-4000-8000-00000000${n}`;
const FAMILY = ID("f001");
const JOIN_CODE = "CLAUDEBDAYS";
const DEVICE = "claude-bdays";
const MIRA = ID("a001");
const KAT = ID("a002");

function psql(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-v", "ON_ERROR_STOP=1"],
    { input: sql, encoding: "utf8" },
  ).trim();
}

function purge() {
  psql(`SELECT set_config('kinboard.hard_delete', 'on', false);
    DELETE FROM devices WHERE family_id = '${FAMILY}' OR hardware_id LIKE '%${DEVICE}%';
    DELETE FROM families WHERE id = '${FAMILY}';`);
}

test.beforeAll(() => {
  purge();
  psql(`INSERT INTO families (id, name, join_code, setup_completed) VALUES ('${FAMILY}', 'claude-bdays', '${JOIN_CODE}', true);
    INSERT INTO settings (family_id, key, value) VALUES ('${FAMILY}', 'locale', '"de"');
    INSERT INTO settings (family_id, key, value) VALUES ('${FAMILY}', 'festivals', '{"enabled": false, "chosen": null}'::jsonb);
    INSERT INTO people (id, family_id, name, color, birth_date) VALUES
      ('${MIRA}', '${FAMILY}', 'claude-Mira', '#16a34a', (current_date - interval '8 years')::date),
      ('${KAT}', '${FAMILY}', 'claude-Kat', '#e11d48', (current_date + 5 - interval '30 years')::date);
    INSERT INTO birthdays (family_id, name, date, person_id) VALUES
      ('${FAMILY}', 'claude-Mira', (current_date - interval '8 years')::date, '${MIRA}'),
      ('${FAMILY}', 'claude-Karl', (current_date - 4 - interval '40 years')::date, NULL),
      ('${FAMILY}', 'claude-Opa', (current_date + 1 - interval '76 years')::date, NULL);`);
});
test.afterAll(purge);

async function openPage(page: Page, path: string) {
  await establishSession(page, JOIN_CODE, `${DEVICE}-${test.info().project.name}`);
  // The screen's language is the device's choice (the NEXT_LOCALE cookie),
  // not the family's; the assertions read German.
  const base = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
  await page.context().addCookies([{ name: "NEXT_LOCALE", value: "de", url: base }]);
  await page.goto(path, { waitUntil: "domcontentloaded" });
  // The app replaces the URL once after a load (CLAUDE.md); WebKit collides with it.
  await page.waitForTimeout(2_500);
}

test.describe("/birthdays", () => {
  test("one list in date order, members' birthdays in it once", async ({ page }) => {
    test.setTimeout(120_000);
    await openPage(page, "/birthdays");
    const rows = page.locator("[data-birthday-row]");
    await expect(rows.first()).toBeVisible({ timeout: 60_000 });
    const names = await rows.evaluateAll((els) => els.map((e) => e.querySelector("p")?.textContent?.trim()));
    expect(names).toEqual(["claude-Mira", "claude-Opa", "claude-Kat", "claude-Karl"]);
    // Mira's entry and her member date are one birthday, the member's.
    await expect(page.locator(`[data-birthday-row="person:${MIRA}"]`)).toContainText("wird heute 8");
    await expect(page.locator('[data-section="soon"]')).toContainText("Morgen");
    await expect(page.locator(`[data-birthday-row="person:${KAT}"]`)).toContainText("Familienmitglied");
    await expect(page.locator('[data-section="later"]')).toContainText("claude-Karl");
  });

  test("a member's sheet leads to Settings and has no delete; an entered one has both", async ({ page }) => {
    test.setTimeout(120_000);
    await openPage(page, "/birthdays");
    await page.locator(`[data-birthday-row="person:${KAT}"]`).click({ timeout: 60_000 });
    const sheet = page.getByTestId("birthday-sheet");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId("birthday-member-note")).toBeVisible();
    await expect(sheet.getByTestId("birthday-sheet-delete")).toHaveCount(0);
    await expect(sheet.getByRole("link", { name: "In den Einstellungen bearbeiten" })).toHaveAttribute("href", `/settings/people#person-${KAT}`);
    await page.keyboard.press("Escape");
    await page.locator("[data-birthday-row]", { hasText: "claude-Karl" }).click();
    await expect(sheet.getByTestId("birthday-sheet-delete")).toBeVisible();
    await expect(sheet.getByTestId("birthday-sheet-edit")).toBeVisible();
  });

  test("Add after an edit closed with Esc starts empty", async ({ page }) => {
    test.setTimeout(120_000);
    await openPage(page, "/birthdays");
    await page.locator("[data-birthday-row]", { hasText: "claude-Opa" }).click({ timeout: 60_000 });
    await page.getByTestId("birthday-sheet-edit").click();
    const form = page.getByTestId("birthday-form");
    await expect(form.getByLabel("Name")).toHaveValue("claude-Opa");
    await page.keyboard.press("Escape");
    // Back on Opa's sheet; close that too.
    await expect(page.getByTestId("birthday-sheet")).toBeVisible();
    // Until the form's exit animation ends it is still the top layer and
    // would take the next Escape.
    await expect(form).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("birthday-sheet")).toHaveCount(0);
    await page.getByRole("button", { name: "Neuer Geburtstag" }).filter({ visible: true }).first().click();
    await expect(form.getByLabel("Name")).toHaveValue("");
    await expect(form.getByLabel("Tag")).toHaveValue("");
  });

  test("a two-digit year is refused at the field and nothing is saved", async ({ page }) => {
    test.setTimeout(120_000);
    await openPage(page, "/birthdays");
    await expect(page.locator("[data-birthday-row]").first()).toBeVisible({ timeout: 60_000 });
    await page.getByRole("button", { name: "Neuer Geburtstag" }).filter({ visible: true }).first().click();
    const form = page.getByTestId("birthday-form");
    await form.getByLabel("Name").fill("claude-Neu");
    await form.getByLabel("Tag").fill("15");
    await form.getByLabel("Jahr (optional)").fill("85");
    await page.getByTestId("birthday-save").click();
    await expect(form.getByText("Bitte das Jahr vierstellig eingeben")).toBeVisible();
    // No month chosen either: said, not swallowed.
    await expect(form.getByText("Bitte den Monat wählen.")).toBeVisible();
    await expect(form.getByLabel("Jahr (optional)")).toHaveAttribute("aria-invalid", "true");
    expect(psql(`SELECT count(*) FROM birthdays WHERE family_id = '${FAMILY}' AND name = 'claude-Neu'`)).toBe("0");
  });
});

test("the calendar shows birthdays behind its Geburtstage chip", async ({ page }) => {
  test.setTimeout(120_000);
  await openPage(page, "/calendar");
  const mira = page.getByText("claude-Mira wird 8").first();
  await expect(mira).toBeVisible({ timeout: 60_000 });
  const chip = page.getByRole("button", { name: "Geburtstage" });
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByText("claude-Mira wird 8")).toHaveCount(0);
  // Kept for the family, as the calendar's other display switches are.
  await expect
    .poll(() => psql(`SELECT value->>'showBirthdays' FROM settings WHERE family_id = '${FAMILY}' AND key = 'calendar_display'`))
    .toBe("false");
  await chip.click();
  await expect(page.getByText("claude-Mira wird 8").first()).toBeVisible();
});
