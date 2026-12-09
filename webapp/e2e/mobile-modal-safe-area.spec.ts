import { expect, test } from "@playwright/test";
import { establishSession } from "./session";

const familyCode = process.env.FAMILY_CODE;
test.skip(!familyCode, "needs FAMILY_CODE and a running stack");

test("task dialog fits notched portrait and short landscape screens", async ({ page }) => {
  await establishSession(page, familyCode!, "modal-safe-area-test");
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto("/todos");
  await page.evaluate(() => {
    const root = document.documentElement;
    root.style.setProperty("--modal-safe-top", "52px");
    root.style.setProperty("--modal-safe-bottom", "34px");
    root.style.setProperty("--modal-safe-left", "44px");
    root.style.setProperty("--modal-safe-right", "0px");
  });

  await page.getByRole("button", { name: /Neue Aufgabe|New task/i }).click();
  const dialog = page.getByRole("dialog", { name: /Neue Aufgabe erstellen|Create new task/i });
  await expect(dialog).toBeVisible();

  async function expectSafeBounds(width: number, height: number, horizontalInset: number, verticalInset: number) {
    await expect(async () => {
      const bounds = await dialog.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(horizontalInset - 1);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width - horizontalInset + 1);
      expect(bounds!.y).toBeGreaterThanOrEqual(verticalInset - 1);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height - verticalInset + 1);
    }).toPass({ timeout: 10_000 });
  }

  // A phone in portrait gets the task sheet as a bottom sheet (the Home
  // Assistant sheet's placement): the full width, rising from the bottom
  // edge, its top below the notch and its buttons above the home indicator.
  await expect(async () => {
    const bounds = await dialog.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.y).toBeGreaterThanOrEqual(52 - 1);
    expect(Math.round(bounds!.y + bounds!.height)).toBe(700);
    expect(Math.round(bounds!.width)).toBe(390);
  }).toPass({ timeout: 10_000 });
  await dialog.getByRole("button", { name: /^(Mehr|More)$/ }).click();
  const scroll = await dialog.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return { top: element.scrollTop, hidden: element.scrollHeight - element.clientHeight };
  });
  expect(scroll.hidden, "the long form should scroll within the dialog").toBeGreaterThan(0);
  expect(scroll.top).toBeGreaterThan(0);
  const create = dialog.getByRole("button", { name: /Aufgabe erstellen|Create task/i });
  await expect(create).toBeVisible();
  const button = await create.boundingBox();
  expect(button!.y + button!.height).toBeLessThanOrEqual(700 - 34 + 1);

  await page.setViewportSize({ width: 844, height: 390 });
  await expectSafeBounds(844, 390, 44, 52);
});
