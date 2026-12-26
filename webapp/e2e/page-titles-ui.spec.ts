import { test, expect, type Page } from "@playwright/test";
import { establishSession } from "./session";

/**
 * The tab, the history and a screen reader are told which page is open. Every
 * page was called "Tiedenwerk", and Next announces a page change by
 * document.title, only when that changed: nothing was ever said (#915).
 *
 * Pages change by a tap here, not by page.goto: a first load is announced by
 * the browser itself, and Next writes its own <title> again on the way.
 */
const FAMILY_CODE = process.env.FAMILY_CODE ?? "";
test.skip(!FAMILY_CODE, "needs FAMILY_CODE and a running stack");
test.use({ serviceWorkers: "block", locale: "en-US" });

const announced = (page: Page) =>
  page.evaluate(() => document.querySelector("next-route-announcer")?.shadowRoot?.textContent ?? "");

test("each page names the tab and is announced", async ({ page }) => {
  test.setTimeout(240_000);
  await establishSession(page, FAMILY_CODE, "claude-page-titles");
  // WebKit: the app's own second navigation to /join can interrupt this one (#378).
  await expect(() => page.goto("/settings", { waitUntil: "domcontentloaded" })).toPass({ timeout: 60_000 });
  await expect(page).toHaveTitle("Settings – Tiedenwerk", { timeout: 60_000 });
  // The client navigates to the same address once more shortly after a load.
  await page.waitForTimeout(2_500);
  await page.evaluate(() => {
    (window as unknown as { sameDocument: boolean }).sameDocument = true;
  });

  // The settings are a list of closed categories; people and devices are in this one.
  await page.locator("#settings-category-family").click();
  const seen = new Set([await page.title()]);
  // A settings page, two of the board's own, and Home, whose name is the app's.
  for (const link of ['main a[href^="/settings/"]', 'a[href="/calendar"]', 'a[href="/shopping"]', 'a[href="/"]']) {
    const target = page.locator(link).filter({ visible: true }).first();
    const href = (await target.getAttribute("href"))!;
    await target.click();
    await expect(page).toHaveURL(new RegExp(`${href}$`), { timeout: 60_000 });
    if (href === "/") {
      await expect(page).toHaveTitle("Tiedenwerk");
    } else {
      await expect(page).toHaveTitle(/^.+ – Tiedenwerk$/);
      await expect(page).toHaveTitle(`${await page.locator("main h1").first().innerText()} – Tiedenwerk`);
    }
    const title = await page.title();
    expect(seen.has(title), `${href} has a title of its own`).toBe(false);
    seen.add(title);
    await expect.poll(() => announced(page), { message: `${href} is announced` }).toBe(title);
  }
  expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument), "no full page load").toBe(true);
});
