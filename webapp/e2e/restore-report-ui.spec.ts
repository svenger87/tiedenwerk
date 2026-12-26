import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { dbContainer } from "./whole-database";

/**
 * On the screen (#905): what a restore left out stays over the page that
 * comes next, a reload included, until it is closed by hand; Settings says
 * why a backup download is refused, and that an update waits for its backup.
 *
 * The import answers with the stack's own family (a stub), so the device
 * really joins and the join page is really left.
 */
const familyCode = process.env.FAMILY_CODE;
test.skip(!familyCode, "Set FAMILY_CODE for the local stack");
test.use({ serviceWorkers: "block" });

const DEVICE = `claude-restore-report-${process.pid}`;
test.afterAll(() => {
  if (!familyCode) return;
  execFileSync("docker", ["exec", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-qc", `DELETE FROM devices WHERE name = '${DEVICE}'`]);
});

async function restore(page: Page, baseURL: string | undefined) {
  let hits = 0;
  await page.route("**/api/demo", (r) => r.fulfill({ json: { code: null } }));
  // This browser is no one's screen yet, and the server takes a restore.
  await page.route("**/api/setup/status", (r) => r.fulfill({ json: { hasFamilies: false, newFamiliesAllowed: true } }));
  await page.route("**/api/locale", (r) => r.fulfill({ json: {} }));
  await page.route("**/api/import", (r) => {
    hits++;
    return r.fulfill({
      json: {
        family_id: "00000000-0000-4000-8000-000000000000",
        join_code: familyCode,
        name: "claude",
        warnings: ["photos: skipped 40 photo(s)"],
        notices: [
          { kind: "photos", count: 40 },
          { kind: "rows", table: "recipe_ingredients", count: 3 },
          { kind: "single_events", count: 12 },
          { kind: "reconnect", count: 1 },
        ],
      },
    });
  });
  await page.context().addCookies([{ name: "NEXT_LOCALE", value: "de", url: baseURL ?? "http://localhost:3000" }]);
  await page.goto("/join", { waitUntil: "domcontentloaded" });
  await page.locator("#create-device-name").fill(DEVICE, { timeout: 60_000 });
  await page.locator('input[type="file"]').setInputFiles({ name: "b.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await expect.poll(() => hits).toBe(1);
}

test("a restore's gaps are listed with their numbers until someone closes the list", async ({ page, baseURL }, info) => {
  test.setTimeout(180_000);
  await restore(page, baseURL);
  const report = page.getByTestId("restore-report");
  await expect(page).not.toHaveURL(/\/join/, { timeout: 60_000 });
  await expect(report).toBeVisible({ timeout: 60_000 });
  await expect(report).toContainText("40 Fotos fehlen");
  await expect(report).toContainText("Rezepte: 3 Einträge fehlen");
  await expect(report).toContainText("12 wiederkehrende Termine");
  await page.waitForTimeout(2500);
  await page.screenshot({ path: info.outputPath("report.png") });

  await page.mouse.click(5, 5);
  await expect(report, "a tap beside it does not lose it").toBeVisible();
  // Once the page has settled: it replaces its own address shortly after loading.
  await page.waitForLoadState("load");
  await page.waitForTimeout(4000);
  await page.reload({ waitUntil: "load" });
  await expect(report, "nor does a reload").toBeVisible({ timeout: 60_000 });
  await report.getByRole("button", { name: "Verstanden" }).click();
  await expect(report).toHaveCount(0);

  // Settings, as the same device.
  let asked = 0;
  await page.route("**/api/export/archive*", (r) => {
    expect(r.request().method(), "no download is started").toBe("HEAD");
    asked++;
    return r.fulfill({ status: 413 });
  });
  await page.route("**/api/update-status", (r) =>
    r.fulfill({
      json: {
        status: null, hold: null, pull: null,
        backup: { kind: "space", at: "2026-12-25T03:00:00Z", needMb: 42_300, freeMb: 8_100, retries: true, dir: "/srv/tiedenwerk/backups", logFile: "" },
      },
    }),
  );
  await page.waitForTimeout(2500);
  await page.goto("/settings#data", { waitUntil: "domcontentloaded" });
  const notice = page.getByTestId("update-backup-notice");
  await expect(notice).toBeVisible({ timeout: 60_000 });
  await expect(notice).toContainText("etwa 41,4 GB, frei sind 7,9 GB");
  await notice.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("notice.png") });

  const button = page.getByRole("button", { name: "Sicherung herunterladen" });
  if (!(await button.isVisible())) await page.getByRole("button", { name: /Daten & Sicherheit/ }).first().click();
  await button.click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "zu groß für diese Sicherung" })).toBeVisible();
  expect(asked).toBe(1);
  await page.screenshot({ path: info.outputPath("too-large.png") });
});
