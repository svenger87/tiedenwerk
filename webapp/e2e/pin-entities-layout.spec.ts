import { expect, test, type Locator, type Page } from "@playwright/test";
import { establishSession } from "./session";
import { routeSetting } from "./helpers/route-setting";

/**
 * "Also ask for the PIN for…" in Settings → Home Assistant, in a browser: an
 * entity is found, chosen and added, and nothing in the card is wider than it,
 * long names and ids included. Home Assistant, the PIN and the settings are
 * stubbed, and writes are caught: the family's own are neither needed nor
 * changed. SHOT_DIR=<dir> saves pictures of the card, light and dark, at the
 * sizes a household uses.
 */
const code = process.env.FAMILY_CODE;
const SHOTS = process.env.SHOT_DIR;
const LANGUAGE = process.env.SHOT_LANG ?? "en";
test.skip(!code, "Needs a family session");
test.use({ serviceWorkers: "block" });
test.describe.configure({ timeout: 180_000 });
// A setting still being fetched when the test ends is not its failure.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

const ENTITIES = [
  ["switch.driveway_gate_relay", "Driveway gate"],
  ["script.open_the_gate_for_ten_minutes_and_close_it_again", "Open the gate for ten minutes and close it again"],
  ["script.parcel_box", "Parcel box"],
  ["script.film_night", "Film night"],
  ["button.front_door_buzzer", "Front door buzzer"],
  ["light.hall", "Hall"],
].map(([entity_id, name]) => ({ entity_id, name, domain: entity_id.split(".")[0], state: "off", attributes: {}, last_changed: "2026-12-30T10:00:00Z" }));

async function open(page: Page, stored: unknown = ["switch.driveway_gate_relay", "button.old_garage_door_opener"]) {
  let list = stored;
  const hits = { entities: 0, hints: 0 };
  await establishSession(page, code!, "claude-pin-entities");
  await page.context().addCookies([{ name: "NEXT_LOCALE", value: LANGUAGE, url: process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000" }]);
  // From the context: a page that got an earlier test's cookies has not been anywhere yet.
  const cookie = (await page.context().cookies()).find((c) => c.name === "tiedenwerk-family");
  const familyId = cookie ? (JSON.parse(decodeURIComponent(cookie.value)) as { state: { family: { id: string } } }).state.family.id : null;
  expect(familyId, "the session names its family").not.toBeNull();
  // The PIN was entered a moment ago.
  await page.addInitScript((id) => sessionStorage.setItem("tiedenwerk_settings_unlock", JSON.stringify({ familyId: id, at: Date.now() })), familyId);
  await page.route(/\/api\/pin(\?|$)/, (route) => route.fulfill({ json: { set: true, ok: true } }));
  await page.route(/\/api\/settings\?.*key=home_assistant(&|$)/, (route) =>
    route.fulfill({ json: { value: { url: "http://home-assistant.invalid:8123", access_token: "e2e-not-a-token", dashboards: [] } } }));
  await page.route(/\/api\/homeassistant\?/, (route) => route.fulfill({ json: { connected: true, config: { location_name: "Home", version: "2026.12.1" } } }));
  await page.route(/\/api\/homeassistant\/states\?/, (route) => {
    hits.entities++;
    return route.fulfill({ json: { entities: ENTITIES } });
  });
  await page.route(/\/api\/homeassistant\/pin-suggestions\?/, (route) => {
    hits.hints++;
    return route.fulfill({ json: { scripts: ["script.open_the_gate_for_ten_minutes_and_close_it_again", "script.parcel_box"] } });
  });
  await routeSetting(page, "ha_pin_to_open", () => ({ value: true }));
  await routeSetting(page, "ha_pin_entities", () => ({ value: list }));
  await page.route("**/api/settings", (route) => {
    const body = route.request().postDataJSON() as { key: string; value: string[] };
    if (body.key === "ha_pin_entities") list = body.value;
    return route.fulfill({ json: { value: body.value } });
  });
  for (let attempt = 0; ; attempt++) {
    try {
      await page.goto("/settings/homeassistant", { waitUntil: "domcontentloaded" });
      break;
    } catch (err) {
      if (attempt >= 4 || !/interrupted by another navigation/i.test(String(err))) throw err;
    }
  }
  const card = page.locator("#pin-to-open");
  await expect(card.getByTestId("pin-suggestions")).toBeVisible({ timeout: 90_000 });
  expect(hits.entities).toBeGreaterThan(0);
  expect(hits.hints).toBeGreaterThan(0);
  return { card, list: () => list };
}

/** As a damaged backup may leave it: one entry can still be read. */
const DAMAGED = ["switch.driveway_gate_relay", "Garage door", 7];

const tooWide = (card: Locator) =>
  card.evaluate((el) => {
    const right = el.getBoundingClientRect().right;
    return [...el.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > right + 0.5).map((e) => e.outerHTML.slice(0, 120));
  });

test("an entity is chosen from the list and added; everything fits the card", async ({ page }) => {
  test.skip(LANGUAGE !== "en", "the names of the controls are the English ones");
  const { card, list } = await open(page);
  await expect(card.locator('li[data-entity-id="button.old_garage_door_opener"]')).toContainText("Home Assistant doesn't know this any more");
  await card.getByRole("combobox", { name: "Add an entity" }).click();
  // Neither what is listed already nor what the server does not watch.
  await expect(page.locator("[role=option][data-entity-id]")).toHaveCount(4);
  await page.locator('[role=option][data-entity-id="button.front_door_buzzer"]').click();
  await expect(card.locator('li[data-entity-id="button.front_door_buzzer"]')).toContainText("Front door buzzer");
  expect(list()).toEqual(["switch.driveway_gate_relay", "button.old_garage_door_opener", "button.front_door_buzzer"]);

  await card.getByRole("button", { name: "Ask for the PIN for Open the gate for ten minutes and close it again" }).click();
  await expect(card.locator('li[data-entity-id^="script.open_the_gate"]')).toBeVisible();

  expect(await tooWide(card)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test("a damaged list is saved again with what is left of it; the note fits the card", async ({ page }) => {
  test.skip(LANGUAGE !== "en", "the names of the controls are the English ones");
  const { card, list } = await open(page, DAMAGED);
  const note = card.getByTestId("pin-entities-damaged");
  await expect(note).toBeVisible();
  expect(await tooWide(card)).toEqual([]);
  await note.getByRole("button", { name: "Save the list again" }).click();
  await expect(note).toHaveCount(0);
  expect(list()).toEqual(["switch.driveway_gate_relay"]);
});

for (const [state, stored] of [["", undefined], ["damaged-", DAMAGED]] as const) test(`pictures ${state || "as usual"}`, async ({ page }) => {
  test.skip(!SHOTS, "only with SHOT_DIR");
  const { card } = await open(page, stored);
  await page.addStyleTag({ content: "*,*::before,*::after{transition:none!important;animation:none!important}nextjs-portal{display:none!important}" });
  for (const [name, width, height] of [["handy", 390, 844], ["kueche", 1080, 1920], ["quer", 1920, 1080]] as const) {
    await page.setViewportSize({ width, height });
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.waitForTimeout(300);
      await page.evaluate((t) => {
        document.documentElement.classList.remove("light", "dark");
        document.documentElement.classList.add(t);
        document.documentElement.style.colorScheme = t;
      }, theme);
      // On a phone the card is taller than the screen: its top, then its list.
      for (const [part, at] of (name === "handy" ? [["1", card], ["2", card.getByTestId("pin-entities")]] : [["", card]]) as [string, typeof card][]) {
        await at.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 80));
        await page.waitForTimeout(500);
        await page.screenshot({ path: `${SHOTS}/${state}${test.info().project.name}-${name}${part}-${theme}.png` });
      }
    }
  }
});
