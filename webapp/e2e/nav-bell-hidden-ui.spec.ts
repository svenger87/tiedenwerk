import { test, expect } from "@playwright/test";
import { execFileSync } from "child_process";
import { establishSession } from "./session";
import { dbContainer } from "./whole-database";
import { gotoAfterJoin } from "./throwaway-family";

/**
 * Settings → Navigation → Bell in the navigation (discussion #282): switched
 * off, this device's bar has no bell and no unread count, on every page, and
 * the same notifications are read under Settings → Notifications. Per
 * device, in local storage. Needs the stack (FAMILY_CODE) and a dev server.
 */

const familyCode = process.env.FAMILY_CODE;
test.skip(!familyCode, "Set FAMILY_CODE for the local stack");
const DEVICE = "claude-nav-bell";
const KEY = "tiedenwerk.notification-bell-hidden";

test.afterAll(() => {
  execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-c", `DELETE FROM devices WHERE hardware_id = 'e2e-${DEVICE}'`],
    { encoding: "utf8" },
  );
});

for (const size of [
  { name: "wide screen", width: 1280, height: 800 },
  { name: "phone", width: 390, height: 844 },
]) {
  test(`the bell leaves the bar on a ${size.name}, and Settings still lists the notifications`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: size.width, height: size.height });
    await establishSession(page, familyCode!, DEVICE);
    // WebKit: the join page's own redirect can interrupt the first navigation.
    await gotoAfterJoin(page, "/settings/navigation");
    await page.evaluate((key) => localStorage.removeItem(key), KEY);
    await page.reload({ waitUntil: "domcontentloaded" });

    // Both bars are in the page and one is hidden by CSS: count what is drawn.
    const bell = page.getByTestId("notification-bell");
    const drawnBell = bell.filter({ visible: true });
    await expect(drawnBell).toHaveCount(1, { timeout: 30_000 });

    const toggle = page.getByTestId("notification-bell-switch");
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    expect(await page.evaluate((key) => localStorage.getItem(key), KEY)).toBe("true");
    // Gone at once, with its count, without a reload.
    await expect(bell).toHaveCount(0);
    await expect(page.getByTestId("notification-bell-count")).toHaveCount(0);

    // A full page load never draws it, not even for a frame: watched from
    // before the first script runs.
    await page.addInitScript(() => {
      const w = window as unknown as { __bellSeen: boolean };
      w.__bellSeen = false;
      new MutationObserver(() => {
        if (document.querySelector('[data-testid="notification-bell"]')) w.__bellSeen = true;
      }).observe(document, { childList: true, subtree: true });
    });
    await page.waitForTimeout(2_500);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator('nav a[href="/"]').filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_000);
    expect(await page.evaluate(() => (window as unknown as { __bellSeen: boolean }).__bellSeen)).toBe(false);

    // And on every other page: the nav is drawn, the bell is not.
    await page.waitForTimeout(2_500); // WebKit: let the app's own re-navigation land first
    await gotoAfterJoin(page, "/todos");
    await expect(page.locator('nav a[href="/"]').filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });
    await expect(bell).toHaveCount(0);

    // The list is still there to look things up.
    await page.waitForTimeout(2_500);
    await gotoAfterJoin(page, "/settings/notifications");
    const overview = page.getByTestId("notification-overview");
    await expect(overview).toBeVisible({ timeout: 30_000 });
    // One of the list's own three states: rows, "off on this device", or the empty line.
    await expect(
      overview.locator('[data-testid="notification-row"], [data-testid="notifications-off"], [data-testid="notifications-empty"]').first(),
    ).toBeVisible({ timeout: 15_000 });
    await expect(bell).toHaveCount(0);

    // Back on: the bell returns.
    await page.waitForTimeout(2_500);
    await gotoAfterJoin(page, "/settings/navigation");
    await page.getByTestId("notification-bell-switch").click();
    await expect(drawnBell).toHaveCount(1);
    await page.evaluate((key) => localStorage.removeItem(key), KEY);
  });
}
