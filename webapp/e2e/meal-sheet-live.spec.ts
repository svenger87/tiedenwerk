import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { establishSession } from "./session";
import { dbContainer } from "./whole-database";

/*
  The meal sheet replaced three dialogs: "Mahlzeit hinzufügen" with its
  "oder Notiz" half, "Notiz bearbeiten", and "Umplanen". Two things the old
  flow could not do in one place are pinned here against the live stack:

  - A meal with just a name is planned and edited in the same sheet as a
    recipe meal (it used to be a note in a dialog of its own).
  - The meal type is picked in the sheet: a breakfast is one tap, where it
    used to be "add" (always on dinner) and then "Umplanen".
*/
const FAMILY_CODE = process.env.FAMILY_CODE ?? "";
const PREFIX = "claude-sheet";

function psql(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-c", sql],
    { encoding: "utf8" },
  ).trim();
}

test.describe("the meal sheet", () => {
  test.skip(!FAMILY_CODE, "FAMILY_CODE is needed for the authenticated meal planner");

  const written: string[] = [];
  test.afterEach(() => {
    for (const note of written.splice(0)) psql(`DELETE FROM meal_plan_entries WHERE note LIKE '${note}%';`);
  });

  test.beforeEach(async ({ page }) => {
    // The phone: its floating button adds on today, in the week on screen.
    await page.setViewportSize({ width: 390, height: 844 });
    // The dev server's overlay button sits bottom-left, over the sheet's
    // Delete on a phone; next dev only, as other specs do.
    await page.addInitScript(() => {
      const hide = () => {
        const el = document.createElement("style");
        el.textContent = "nextjs-portal{display:none!important}";
        document.head.appendChild(el);
      };
      if (document.head) hide();
      else document.addEventListener("DOMContentLoaded", hide);
    });
    await establishSession(page, FAMILY_CODE, "Meal Sheet Test");
    await page.goto("/meals", { waitUntil: "domcontentloaded" });
  });

  test("a meal with just a name is planned and renamed in the same sheet", async ({ page }) => {
    const name = `${PREFIX} ${test.info().project.name} ${Date.now()}`;
    written.push(name);

    await page.getByRole("button", { name: "Add meal", exact: true }).last().click();
    const sheet = page.getByRole("dialog", { name: "Plan a meal" });
    await sheet.getByPlaceholder("Search recipes or type a dish").fill(name);
    await sheet.getByRole("button", { name: "Plan", exact: true }).click();
    await expect(sheet).toHaveCount(0);

    await page.locator("[data-meal-open]").filter({ hasText: name }).click();
    const edit = page.getByRole("dialog", { name });
    const dish = edit.getByRole("textbox", { name: "Dish" });
    await expect(dish).toHaveValue(name);
    await dish.fill(`${name} renamed`);
    await edit.getByRole("button", { name: "Save" }).click();

    await expect(page.getByText(`${name} renamed`, { exact: true })).toBeVisible();
    // Still a meal with just a name: the name is the row's note, no recipe.
    expect(psql(`SELECT count(*) FROM meal_plan_entries WHERE note = '${name} renamed' AND recipe_id IS NULL;`)).toBe("1");
  });

  test("a breakfast is one tap in the sheet, not an add and a move", async ({ page }) => {
    const name = `${PREFIX} breakfast ${test.info().project.name} ${Date.now()}`;
    written.push(name);

    await page.getByRole("button", { name: "Add meal", exact: true }).last().click();
    const sheet = page.getByRole("dialog", { name: "Plan a meal" });
    await sheet.getByRole("radio", { name: "Breakfast" }).click();
    await sheet.getByPlaceholder("Search recipes or type a dish").fill(name);
    await sheet.getByRole("button", { name: "Plan", exact: true }).click();
    await expect(page.getByText(name, { exact: true })).toBeVisible();

    expect(psql(`SELECT meal_type FROM meal_plan_entries WHERE note = '${name}';`)).toBe("breakfast");
  });
});
