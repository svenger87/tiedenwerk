import { expect, test, type Page } from "@playwright/test";
import { FAMILY_STORE_COOKIE } from "../src/lib/family-store-cookie";

test.skip(!process.env.FAMILY_CODE, "needs a running app");
test.use({ serviceWorkers: "block" });

const sampleId = "00000000-0000-0000-0000-000000000001";

// Model the reset on this page only. Never reseed the database under other
// visitors or test workers. The server still supplies the public-demo flag.
async function storedScreen(page: Page, familyId: string) {
  const config = await page.request.get("/api/demo");
  expect(config.ok()).toBe(true);
  const url = new URL(config.url()).origin;
  const family = { id: familyId, name: "Sample", setup_completed: true };
  const device = { id: "00000000-0000-4000-8000-000000000100", family_id: familyId };
  const value = encodeURIComponent(JSON.stringify({ state: { family, device }, version: 0 }));
  await page.context().addCookies([{ name: FAMILY_STORE_COOKIE, value, url }, { name: "NEXT_LOCALE", value: "en", url }]);
  await page.route("**/api/setup/status", (r) => r.fulfill({ json: { hasFamilies: true } }));
  await page.route("**/api/session/recognize", (r) => r.fulfill({ json: { devices: [] } }));
  return { family, device, demo: !!(await config.json()).code };
}

const revoked = { token: null, expiresAt: null, session: "revoked" };
const unreachable = "Can't reach the Tiedenwerk server";

test("a removed private screen still needs to rejoin, even on a public server", async ({ page }) => {
  await storedScreen(page, "00000000-0000-4000-8000-000000000099");
  await page.route("**/api/session/token", (r) => r.fulfill({ json: revoked }));
  await page.route("**/rest/v1/**", (r) => r.fulfill({ json: [] }));
  await page.goto("/shopping");
  await expect(page.getByRole("heading", { name: "This screen was removed from the family" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open demo" })).toHaveCount(0);
});

test("a reset in an open tab offers one explicit tap back to the same page", async ({ page }) => {
  const { family, device, demo } = await storedScreen(page, sampleId);
  test.skip(!demo, "only the shared public demo is periodically replaced");
  await page.clock.install();
  let reset = false;
  let joins = 0;
  let checks = 0;
  const confirmation = Promise.withResolvers<void>();
  const active = { token: "fixture", expiresAt: Math.floor(Date.now() / 1000) + 3600, session: "ok" };
  await page.route("**/api/session/token", (r) => {
    checks++;
    return r.fulfill({ json: reset ? revoked : active });
  });
  await page.route("**/api/session/join", (r) => {
    joins++;
    reset = false;
    return r.fulfill({ json: { family, device, ...active } });
  });
  await page.route("**/rest/v1/**", async (r) => {
    const table = new URL(r.request().url()).pathname.split("/").pop();
    if (table === "families" && joins) await confirmation.promise;
    if (table === "families") return r.fulfill({ json: [family] });
    if (table === "devices" && !reset) return r.fulfill({ json: [device] });
    return r.fulfill({ json: [] });
  });
  await page.goto("/shopping");
  const menu = page.getByTestId("shopping-more");
  await expect(menu).toBeVisible();
  const before = checks;
  reset = true;
  await page.clock.fastForward(61_000);
  await expect(page.getByText(/The sample household has been refreshed/)).toBeVisible();
  expect(checks).toBeGreaterThan(before);
  expect(joins).toBe(0);
  // Reading the welcome page must not use up the connection timeout.
  // Hold the new session check so even a brief false alarm is observable.
  await page.clock.fastForward(18_000);
  await page.getByRole("button", { name: "Open demo" }).click();
  await expect(page).toHaveURL(/\/shopping$/);
  try {
    await expect(page.getByText(unreachable, { exact: true })).toHaveCount(0, { timeout: 2_000 });
    await expect(page.locator('[aria-busy="true"]').filter({ hasText: "Loading…" })).toBeVisible();
  } finally {
    confirmation.resolve();
  }
  await expect(menu).toBeVisible();
  // The route announcer can retain a wrong heading after it leaves the page.
  await expect(page.getByText(unreachable, { exact: true })).toHaveCount(0);
  expect(joins).toBe(1);
});

test("a genuinely stalled session check still offers recovery after twelve seconds", async ({ page }) => {
  await storedScreen(page, "00000000-0000-4000-8000-000000000099");
  await page.clock.install();
  const started = Promise.withResolvers<void>();
  const confirmation = Promise.withResolvers<void>();
  await page.route("**/api/session/token", async (r) => {
    started.resolve();
    await confirmation.promise;
    return r.fulfill({ json: revoked });
  });
  await page.route("**/rest/v1/**", (r) => r.fulfill({ json: [] }));
  await page.goto("/shopping");
  await started.promise;
  try {
    // The twelve seconds start when the waiting screen mounts, which can be just
    // after the request above: a jump that came first had no timer to run out.
    await expect(async () => {
      await page.clock.fastForward(13_000);
      await expect(page.getByRole("heading", { name: unreachable })).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Try again" })).toBeEnabled();
    await expect(page.getByText("Checking again automatically…")).toBeVisible();
  } finally {
    confirmation.resolve();
  }
  await expect(page.getByRole("heading", { name: "This screen was removed from the family" })).toBeVisible();
});
