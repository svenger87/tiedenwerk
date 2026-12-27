import { expect, test } from "@playwright/test";
import { establishSession } from "./session";
import { gotoAfterJoin } from "./throwaway-family";

/**
 * Home under the screensaver on a wall screen: not painted, but still laid
 * out, so on wake everything is where it was. A computer's stays as it is. Needs the stack (FAMILY_CODE)
 * and a dev server (PLAYWRIGHT_BASE_URL).
 */

const familyCode = process.env.FAMILY_CODE;
test.skip(!familyCode || !process.env.PLAYWRIGHT_BASE_URL, "needs FAMILY_CODE, PLAYWRIGHT_BASE_URL and a running stack");
test.use({ viewport: { width: 1080, height: 1920 }, serviceWorkers: "block" });

test("a wall screen's Home is not painted under the screensaver, and stays laid out", async ({ page }) => {
  test.setTimeout(120_000);
  await establishSession(page, familyCode!, "claude-e2e-screensaver-covers");
  await gotoAfterJoin(page, "/");
  const main = page.locator("main");
  await expect(main).toBeVisible({ timeout: 60_000 });
  const visibility = () => main.evaluate((el) => getComputedStyle(el).visibility);
  const saver = page.getByTestId("screensaver-clock-digits");
  const cover = () => page.evaluate(() => window.dispatchEvent(new CustomEvent("tiedenwerk:preview-screensaver")));

  // A computer keeps its page: a hidden field would lose its focus.
  await page.evaluate(() => document.documentElement.removeAttribute("data-kiosk"));
  await cover();
  await expect(saver).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  expect(await visibility()).toBe("visible");
  await page.locator("body").press("Shift");
  await expect(saver).toHaveCount(0);

  await page.evaluate(() => document.documentElement.setAttribute("data-kiosk", "true"));
  await cover();
  await expect(saver).toBeVisible({ timeout: 20_000 });
  await expect.poll(visibility).toBe("hidden");
  // Laid out exactly as when it shows, so nothing measures itself wrong meanwhile.
  const [hidden, shown] = await main.evaluate((el: HTMLElement) => {
    const boxes = () => [...el.querySelectorAll("*")].map((e) => Object.values(e.getBoundingClientRect().toJSON()).join()).join(" ");
    const covered = boxes();
    el.style.cssText = "visibility: visible; transition: none";
    const open = boxes();
    el.style.cssText = "";
    return [covered, open];
  });
  expect(hidden).toBe(shown);
  await page.locator("body").press("Shift");
  await expect(saver).toHaveCount(0);
  expect(await visibility()).toBe("visible");
});
