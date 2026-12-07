import { expect, test, type Locator, type Page } from "@playwright/test";
import { establishSession } from "./session";

/*
  The room screen on the household's own screens: the kitchen's 1080×1920
  portrait panel, a 1920×1080 landscape one, and a phone.

  Before this, every room was one full-width block on every screen, so a
  landscape wall panel showed one and a half rooms and a sea of empty tile
  slots, and a sensor tile next to a thermostat was stretched to the
  thermostat's height. Rooms now sit side by side as cards wherever there is
  room for them, and on a landscape wall panel the detail sheet docks to the
  right edge instead of covering the house in the middle.

  Home Assistant, the rooms and the catalogue are stubbed, so the layout is the
  only thing under test. The service worker is blocked — it answers fetches
  before `page.route` sees them — and every stub counts its hits, so a route
  that never fired cannot be why this is green.
*/

const FAMILY_CODE = process.env.FAMILY_CODE ?? "";
test.skip(!FAMILY_CODE, "needs FAMILY_CODE to reach the automation page");
test.use({ serviceWorkers: "block" });

const now = new Date().toISOString();
const ent = (entity_id: string, state: string, attributes: Record<string, unknown> = {}) => ({
  entity_id,
  domain: entity_id.split(".")[0],
  name: entity_id,
  state,
  attributes,
  last_changed: now,
});

/** Four rooms, five devices each, every kind of tile among them. */
const ROOMS = [
  { id: "wall-r1", name: "Wall living room", entities: [
    ent("climate.wall_living", "heat", { current_temperature: 20.5, temperature: 21, target_temp_step: 0.5, min_temp: 7, max_temp: 30, supported_features: 1 }),
    ent("sensor.wall_living_humidity", "48", { device_class: "humidity", unit_of_measurement: "%" }),
    ent("media_player.wall_living_tv", "playing", { media_title: "News at six", supported_features: 1 | 16384 }),
    ent("number.wall_living_boost", "40", { mode: "box", min: 0, max: 120, step: 10, unit_of_measurement: "min" }),
    ent("light.wall_living_lamp", "off", { supported_color_modes: ["brightness"] }),
  ] },
  { id: "wall-r2", name: "Wall kitchen", entities: [
    ent("light.wall_kitchen_ceiling", "on", { brightness: 178, supported_color_modes: ["brightness"] }),
    ent("light.wall_kitchen_counter", "on", { brightness: 120, supported_color_modes: ["brightness"] }),
    ent("sensor.wall_kitchen_temp", "21.46", { device_class: "temperature", unit_of_measurement: "°C" }),
    ent("cover.wall_kitchen_blind", "open", { supported_features: 15, current_position: 40 }),
    ent("binary_sensor.wall_kitchen_window", "on", { device_class: "window" }),
  ] },
  { id: "wall-r3", name: "Wall hall", entities: [
    ent("lock.wall_front_door", "locked"),
    ent("binary_sensor.wall_front_door", "off", { device_class: "door" }),
    ent("scene.wall_evening", "unknown"),
    ent("script.wall_goodnight", "off"),
    ent("light.wall_hall", "unavailable"),
  ] },
  { id: "wall-r4", name: "Wall office", entities: [
    ent("switch.wall_office_fan", "on"),
    ent("input_select.wall_office_mode", "Work", { options: ["Work", "Call", "Away"] }),
    ent("valve.wall_office_tap", "closed", { device_class: "water", supported_features: 3 }),
    ent("button.wall_office_chime", "unknown"),
    ent("light.wall_office_desk", "on", { brightness: 255, supported_color_modes: ["brightness"] }),
  ] },
];

const STATES = ROOMS.flatMap((r) => r.entities);
/** Names worth reading in full: two words that do not fit one line of a narrow tile. */
const NAMES: Record<string, string> = { "light.wall_kitchen_counter": "Counter lights" };
/** The tile's name: the entity id's last part, so the spec can find it again. */
const nameOf = (entityId: string) => NAMES[entityId] ?? entityId.split(".")[1].replace(/_/g, "-");

async function stub(page: Page, familyId: () => string): Promise<{ states: () => number }> {
  let states = 0;
  await page.route(/\/api\/homeassistant\/family-states\?/, (route) => {
    states++;
    return route.fulfill({
      status: 200,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
      body: JSON.stringify({ entities: STATES, fetchedAt: now }),
    });
  });
  await page.route(/\/api\/settings\?.*key=home_assistant(&|$)/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ value: { url: "http://home-assistant.invalid:8123", access_token: "e2e-not-a-token", dashboards: [] } }),
    }),
  );
  await page.route(/\/api\/rooms\?/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        rooms: ROOMS.map((r, position) => ({ id: r.id, family_id: familyId(), name: r.name, icon: "home", color: null, position })),
      }),
    }),
  );
  await page.route(/\/api\/catalogue\?/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: ROOMS.flatMap((r) =>
          r.entities.map((e, i) => ({
            id: `wall-${e.entity_id}`,
            family_id: familyId(),
            kind: "ha_entity",
            entity_id: e.entity_id,
            name: nameOf(e.entity_id),
            room_id: r.id,
            image_url: null,
            position: i,
          })),
        ),
      }),
    }),
  );
  return { states: () => states };
}

/** The room cards, in the order the page draws them. */
const roomCards = (page: Page) => page.locator("#main-content section");

/** One device's tile: the nearest `rounded-2xl` box around its name. */
const tile = (page: Page, entityId: string): Locator =>
  page.locator(
    `xpath=//p[normalize-space(.)="${nameOf(entityId)}"]/ancestor::div[contains(@class,"rounded-2xl")][1]`,
  );

/** Whether an element's text is cut off: clipped, ellipsed or hidden. */
const cut = (el: Locator) =>
  el.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return box.width < 4 || node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1;
  });

/** The alpha of the veil Radix lays behind a dialog (the dialog's previous sibling). */
const overlayAlpha = (dialog: Locator) =>
  dialog.evaluate((node) => {
    const veil = node.previousElementSibling as HTMLElement | null;
    const colour = veil ? getComputedStyle(veil).backgroundColor : "";
    const parts = colour.match(/[\d.]+/g)?.map(Number) ?? [];
    return parts.length === 4 ? parts[3] : parts.length === 3 ? 1 : -1;
  });

async function leftEdges(page: Page): Promise<number[]> {
  const boxes = await roomCards(page).evaluateAll((els) =>
    els.map((el) => Math.round(el.getBoundingClientRect().left)),
  );
  return [...new Set(boxes)];
}

async function widest(page: Page): Promise<number> {
  const widths = await roomCards(page).evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
  return Math.max(...widths);
}

/**
 * Every control on every tile, at least a fingertip in both directions. A
 * switch is drawn small inside a `label` that is its hit area, so a control
 * inside a label is measured by the label.
 */
async function smallControls(page: Page): Promise<string[]> {
  return page.locator("[data-tile-controls]").evaluateAll((groups) =>
    groups.flatMap((group) =>
      Array.from(group.querySelectorAll<HTMLElement>("button, select, label"))
        .filter((el) => el.tagName === "LABEL" || !el.closest("label"))
        .map((el) => ({ el, box: el.getBoundingClientRect() }))
        .filter(({ box }) => box.width < 44 - 0.5 || box.height < 44 - 0.5)
        .map(({ el, box }) => `${el.getAttribute("aria-label") ?? el.textContent} ${box.width}×${box.height}`),
    ),
  );
}

test("the room screen fills the wall screen, and the detail panel docks on landscape", async ({ page, baseURL }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "sets its own viewports; desktop and webkit cover both engines");
  test.setTimeout(120_000);

  await establishSession(page, FAMILY_CODE, `Room wall ${testInfo.project.name}`);
  await page.context().addCookies([{ name: "NEXT_LOCALE", value: "en", url: baseURL ?? "http://localhost:3000" }]);
  const familyId = await page.evaluate(() => {
    const raw = document.cookie.split("; ").find((c) => c.startsWith("tiedenwerk-family="));
    return raw ? (JSON.parse(decodeURIComponent(raw.split("=").slice(1).join("="))).state.family.id as string) : "";
  });
  const hits = await stub(page, () => familyId);

  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/home-automation", { waitUntil: "domcontentloaded" });
  await expect(roomCards(page)).toHaveCount(4, { timeout: 60_000 });
  await expect(tile(page, "light.wall_kitchen_counter").getByText("On · 47%")).toBeVisible({ timeout: 30_000 });
  // WebKit re-navigates to the same URL a moment after a load; let it settle.
  await page.waitForTimeout(2_500);
  expect(hits.states()).toBeGreaterThan(0);

  // ── 1920×1080: rooms side by side, none wider than half the screen ──
  expect((await leftEdges(page)).length).toBeGreaterThanOrEqual(3);
  expect(await widest(page)).toBeLessThanOrEqual(1920 / 2);
  expect(await smallControls(page)).toEqual([]);

  // Each figure once on the thermostat: the stepper shows the target, the line the room.
  const thermostatTile = tile(page, "climate.wall_living");
  await expect(thermostatTile.getByText("21°", { exact: true })).toHaveCount(1);
  await expect(thermostatTile).not.toContainText("→");
  // "Room" says which figure the line's is, beside the stepper's target.
  await expect(thermostatTile).toContainText("Heat · Room 20.5°");
  // A list's choice once, in its dropdown — not again on the line above.
  const modeTile = tile(page, "input_select.wall_office_mode");
  await expect(modeTile.locator("select")).toHaveValue("Work");
  expect(await modeTile.evaluate((n) => (n.textContent ?? "").replace(n.querySelector("select")?.textContent ?? "", ""))).not.toContain("Work");
  // Each stepper button names its device: "Raise wall-living", not a bare "Raise".
  await expect(thermostatTile.getByRole("button", { name: "Raise wall-living", exact: true })).toBeVisible();
  await expect(tile(page, "number.wall_living_boost").getByText("40 min", { exact: true })).toHaveCount(1);

  // The detail panel docks to the right edge, full height, headed by the room.
  await page.getByRole("button", { name: nameOf("climate.wall_living"), exact: true }).click();
  const panel = page.getByRole("dialog");
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Wall living room", { exact: true })).toBeVisible();
  await expect(panel.getByText("climate.wall_living", { exact: true })).toBeAttached();
  // The panel's icon is the tile's: side by side, they describe the device alike.
  const glyph = (scope: Locator) =>
    scope.locator("svg").first().evaluate((svg) =>
      Array.from(svg.classList).filter((c) => c.startsWith("lucide-")).join(" "),
    );
  expect(await glyph(panel.locator("[data-sheet-icon]"))).toBe(
    await glyph(thermostatTile.locator("[data-tile-icon]")),
  );
  // The room stays in view beside the panel: a light veil, not the near-black one.
  expect(await overlayAlpha(panel)).toBeLessThanOrEqual(0.35);
  await expect
    .poll(async () => {
      const box = await panel.boundingBox();
      return box && { right: Math.round(box.x + box.width), top: Math.round(box.y), height: Math.round(box.height), width: Math.round(box.width) };
    })
    .toEqual({ right: 1920, top: 0, height: 1080, width: 448 });
  // Still a dialog: Escape closes it.
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();

  // ── 1080×1920 portrait: two room columns ──
  await page.setViewportSize({ width: 1080, height: 1920 });
  await expect.poll(async () => (await leftEdges(page)).length).toBeGreaterThanOrEqual(2);
  expect(await smallControls(page)).toEqual([]);

  // Two words of a name are read in full, on two lines if need be — not "Counter lig…".
  const counterName = tile(page, "light.wall_kitchen_counter").getByText("Counter lights", { exact: true });
  expect(await cut(counterName)).toBe(false);
  // A blind's Open and Close keep their words in a narrow tile; Stop is its square.
  const blind = tile(page, "cover.wall_kitchen_blind");
  for (const word of ["Open", "Close"]) {
    expect(await cut(blind.getByRole("button", { name: word, exact: true }).locator("[data-label]")), word).toBe(false);
  }
  const stopBox = await blind.getByRole("button", { name: "Stop", exact: true }).boundingBox();
  expect(stopBox && Math.round(stopBox.width)).toBe(44);

  // Two tiles to a room card here; a sensor beside a thermostat keeps its own height.
  const thermostat = await tile(page, "climate.wall_living").boundingBox();
  const humidity = await tile(page, "sensor.wall_living_humidity").boundingBox();
  expect(thermostat && humidity).toBeTruthy();
  expect(Math.round(humidity!.y)).toBe(Math.round(thermostat!.y));
  expect(humidity!.height).toBeLessThan(thermostat!.height - 20);

  // ── 390×844 phone: one column, the heading wraps, the sheet comes up from the bottom ──
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await leftEdges(page)).length).toBe(1);
  expect(await smallControls(page)).toEqual([]);

  const kitchen = roomCards(page).filter({ has: page.getByRole("heading", { level: 2, name: "Wall kitchen" }) });
  const allOff = kitchen.getByRole("button", { name: /Wall kitchen/ });
  const heading = kitchen.getByRole("heading", { level: 2 });
  const chip = kitchen.getByText("2 lights on");
  const [allOffBox, headingBox, chipBox] = await Promise.all([allOff.boundingBox(), heading.boundingBox(), chip.boundingBox()]);
  expect(allOffBox && headingBox && chipBox).toBeTruthy();
  expect(allOffBox!.height).toBeGreaterThanOrEqual(44);
  expect(allOffBox!.x + allOffBox!.width).toBeLessThanOrEqual(390);
  // All off beside the name, the chips on a line of their own under both.
  expect(allOffBox!.y).toBeLessThan(headingBox!.y + headingBox!.height);
  expect(chipBox!.y).toBeGreaterThanOrEqual(Math.max(headingBox!.y + headingBox!.height, allOffBox!.y + allOffBox!.height) - 1);

  await page.getByRole("button", { name: nameOf("sensor.wall_kitchen_temp"), exact: true }).click();
  await expect(panel).toBeVisible();
  await expect
    .poll(async () => {
      const box = await panel.boundingBox();
      return box && { left: Math.round(box.x), bottom: Math.round(box.y + box.height), width: Math.round(box.width) };
    })
    .toEqual({ left: 0, bottom: 844, width: 390 });
  // A phone's sheet covers the page, so its veil stays dark.
  expect(await overlayAlpha(panel)).toBeGreaterThanOrEqual(0.7);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});
