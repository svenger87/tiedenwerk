import { expect, test, type Locator, type Page } from "@playwright/test";
import { establishSession } from "./session";

/*
  The Home screen's device menu (a bottom sheet on a phone, a centred dialog
  from `sm` up) on a phone and on the 1920×1080 landscape
  wall panel: the room screen's tiles on a grid that fills the sheet, every
  control a fingertip, nothing past the edge, and the detail sheet one tap
  away. Chromium and WebKit both, because WebKit is where a layout rule
  quietly does nothing.

  Home Assistant, the rooms and the catalogue are stubbed, so the layout is the
  only thing under test. The service worker is blocked — it answers fetches
  before `page.route` sees them — and every stub counts its hits, so a route
  that never fired cannot be why this is green.

  With SHOT_DIR set it also leaves screenshots of the open menu (All, a room,
  No room) at 390×844, 1080×1920 and 1920×1080, light and dark.
*/

const FAMILY_CODE = process.env.FAMILY_CODE ?? "";
test.skip(!FAMILY_CODE, "needs FAMILY_CODE to reach the Home screen");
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

const ROOMS = [
  { id: "menu-r1", name: "Menu kitchen", entities: [
    ent("light.menu_kitchen_ceiling", "on", { brightness: 178, supported_color_modes: ["brightness"] }),
    ent("light.menu_kitchen_counter", "on", { brightness: 120, supported_color_modes: ["brightness"] }),
    ent("switch.menu_kettle", "on"),
    ent("sensor.menu_kitchen_temp", "21.46", { device_class: "temperature", unit_of_measurement: "°C" }),
    ent("cover.menu_kitchen_blind", "open", { supported_features: 15, current_position: 40 }),
    ent("binary_sensor.menu_kitchen_window", "on", { device_class: "window" }),
  ] },
  { id: "menu-r2", name: "Menu living room", entities: [
    ent("climate.menu_living", "heat", { current_temperature: 20.5, temperature: 21, target_temp_step: 0.5, min_temp: 7, max_temp: 30, supported_features: 1 }),
    ent("media_player.menu_living_tv", "playing", { media_title: "News at six", supported_features: 1 | 16384 }),
    ent("light.menu_living_lamp", "off", { supported_color_modes: ["brightness"] }),
    ent("scene.menu_evening", "unknown"),
  ] },
  { id: "menu-r3", name: "Menu hall", entities: [
    ent("lock.menu_front_door", "locked"),
    ent("binary_sensor.menu_front_door", "off", { device_class: "door" }),
    ent("light.menu_hall", "unavailable"),
  ] },
];
/** Carried over from an old dashboard card, with no room. */
const LOOSE = [ent("light.menu_loose_lamp", "on", { supported_color_modes: ["onoff"] }), ent("switch.menu_loose_plug", "off")];
const STATES = [...ROOMS.flatMap((r) => r.entities), ...LOOSE];
const FAVOURITES = ["light.menu_kitchen_ceiling", "lock.menu_front_door", "switch.menu_gone"];
const nameOf = (entityId: string) => entityId.split(".")[1].replace(/^menu_/, "").replace(/_/g, " ");

async function stub(page: Page, familyId: () => string) {
  const hits = { states: 0, settings: 0, rooms: 0, catalogue: 0 };
  await page.route(/\/api\/homeassistant\/family-states\?/, (route) => {
    hits.states++;
    return route.fulfill({
      status: 200,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
      body: JSON.stringify({ entities: STATES, fetchedAt: now }),
    });
  });
  await page.route(/\/api\/settings\?.*key=home_assistant(&|$)/, (route) => {
    hits.settings++;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ value: { url: "http://home-assistant.invalid:8123", access_token: "e2e-not-a-token", dashboards: [] } }),
    });
  });
  await page.route(/\/api\/rooms\?/, (route) => {
    hits.rooms++;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        rooms: ROOMS.map((r, position) => ({ id: r.id, family_id: familyId(), name: r.name, icon: "home", color: null, position })),
      }),
    });
  });
  await page.route(/\/api\/catalogue\?/, (route) => {
    hits.catalogue++;
    const item = (entity_id: string, room_id: string | null, position: number) => ({
      id: `menu-${entity_id}`,
      family_id: familyId(),
      kind: "ha_entity",
      entity_id,
      name: nameOf(entity_id),
      room_id,
      image_url: null,
      position,
      favourite: FAVOURITES.includes(entity_id),
      favourite_position: FAVOURITES.includes(entity_id) ? FAVOURITES.indexOf(entity_id) : null,
      all_off: entity_id === "switch.menu_kettle",
    });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [
          ...ROOMS.flatMap((r) => r.entities.map((e, i) => item(e.entity_id, r.id, i))),
          item("switch.menu_gone", "menu-r3", 9),
          ...LOOSE.map((e, i) => item(e.entity_id, null, i)),
        ],
      }),
    });
  });
  return hits;
}

const sheet = (page: Page) => page.locator("#lights-control-panel");
const content = (page: Page) => sheet(page).locator("[data-menu-content]");

/** Opens the menu with whichever of its two triggers this width shows. */
async function openMenu(page: Page) {
  await page.getByRole("button", { name: "Control devices" }).filter({ visible: true }).first().click();
  await expect(content(page)).toBeVisible({ timeout: 30_000 });
}

async function pickTab(page: Page, name: string) {
  await sheet(page).getByRole("tab", { name, exact: true }).click();
  await expect(sheet(page).getByRole("tab", { name, exact: true })).toHaveAttribute("aria-selected", "true");
  // The tabs to the top of the sheet, so a screenshot shows what the tab holds.
  await sheet(page).getByRole("tablist").evaluate((el) => el.scrollIntoView({ block: "start" }));
}

/** Distinct left edges of the tiles in `scope`: the number of columns. */
const columns = (scope: Locator) =>
  scope.locator("[data-tile]").evaluateAll((els) => new Set(els.map((el) => Math.round(el.getBoundingClientRect().left))).size);

/** Every control on every tile, and every tab, at least a fingertip in both directions. */
async function smallTargets(page: Page): Promise<string[]> {
  return sheet(page).evaluate((root) =>
    Array.from(root.querySelectorAll<HTMLElement>("[data-tile-controls] button, [data-tile-controls] select, [data-tile-controls] label, [role='tab'], [data-room-status] button"))
      .filter((el) => el.tagName === "LABEL" || !el.closest("label"))
      .map((el) => ({ el, box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && (box.width < 44 - 0.5 || box.height < 44 - 0.5))
      .map(({ el, box }) => `${el.getAttribute("aria-label") ?? el.textContent} ${box.width}×${box.height}`),
  );
}

/** Nothing in the sheet reaches past its right edge. */
async function overflow(page: Page): Promise<string[]> {
  return sheet(page).evaluate((root) => {
    const right = root.getBoundingClientRect().right;
    return Array.from(root.querySelectorAll<HTMLElement>("[data-tile], [data-menu-room], [data-ha-row]"))
      .filter((el) => el.getBoundingClientRect().right > right + 0.5)
      .map((el) => el.getAttribute("data-menu-room") ?? el.textContent?.slice(0, 30) ?? "");
  });
}

async function shoot(page: Page, name: string) {
  const dir = process.env.SHOT_DIR;
  if (!dir) return;
  for (const scheme of ["light", "dark"] as const) {
    await page.evaluate((s) => {
      // As next-themes switches (disableTransitionOnChange): no colour fades caught half-way.
      if (!document.getElementById("shot-no-transitions")) {
        const style = document.createElement("style");
        style.id = "shot-no-transitions";
        style.textContent = "*,*::before,*::after{transition:none!important}";
        document.head.appendChild(style);
      }
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(s);
      document.documentElement.style.colorScheme = s;
    }, scheme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${dir}/${name}-${scheme}.png` });
  }
}

test("the device menu: a grid of the room screen's tiles, on a phone and on the wall", async ({ page, baseURL }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "sets its own viewports; desktop and webkit cover both engines");
  test.setTimeout(180_000);

  await establishSession(page, FAMILY_CODE, `claude-ha-menu-${testInfo.project.name}`);
  await page.context().addCookies([{ name: "NEXT_LOCALE", value: "en", url: baseURL ?? "http://localhost:3000" }]);
  const familyId = await page.evaluate(() => {
    const raw = document.cookie.split("; ").find((c) => c.startsWith("tiedenwerk-family="));
    return raw ? (JSON.parse(decodeURIComponent(raw.split("=").slice(1).join("="))).state.family.id as string) : "";
  });
  const hits = await stub(page, () => familyId);
  const engine = testInfo.project.name === "webkit" ? "webkit" : "chromium";


  const sizes = [
    { width: 390, height: 844, columns: 1 },
    { width: 1080, height: 1920, columns: 5 },
    { width: 1920, height: 1080, columns: 6 },
  ];
  /*
    Loaded once, and resized from there: the app re-navigates to the same URL
    a few seconds after a load (a client-side replace), and WebKit on the dev
    server does it late enough to close a menu opened in between, or to
    interrupt the next `goto`. So: wait for that navigation once (or eight
    seconds without one), then never load again.
  */
  await page.setViewportSize({ width: sizes[0].width, height: sizes[0].height });
  const loaded = page.waitForEvent("framenavigated", { timeout: 8_000 }).catch(() => undefined);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await loaded;
  await page.waitForEvent("framenavigated", { timeout: 8_000 }).catch(() => undefined);
  await page.waitForTimeout(1_000);

  for (const { width, height, columns: expectedColumns } of sizes) {
    await page.setViewportSize({ width, height });
    await openMenu(page);
    await pickTab(page, "All");
    await sheet(page).locator("[data-menu-scroll]").evaluate((el) => el.scrollTo(0, 0));
    const tag = `${engine}-${width}x${height}`;

    // A phone: the sheet rises from the bottom edge, the screen's full width.
    // Wider: a centred dialog with room around it, like every other sheet.
    // Polled: the sheet animates in.
    await expect
      .poll(async () => {
        const box = await sheet(page).boundingBox();
        if (!box) return null;
        if (width < 640) return { left: Math.round(box.x), right: Math.round(box.x + box.width), bottom: Math.round(box.y + box.height) };
        return {
          centreX: Math.abs(box.x + box.width / 2 - width / 2) <= 1,
          centreY: Math.abs(box.y + box.height / 2 - height / 2) <= 1,
          inside: box.x >= 16 && box.x + box.width <= width - 16 && box.y > 0,
        };
      })
      .toEqual(width < 640 ? { left: 0, right: width, bottom: height } : { centreX: true, centreY: true, inside: true });

    // All: the favourites first, then the rooms in their order and No room last.
    await expect(sheet(page).locator('[data-ha-row="favourites"] [data-tile]')).toHaveCount(3);
    await expect(sheet(page).locator('[data-ha-row="favourites"] [data-tile]').last()).toContainText("Not reachable");
    await expect(content(page).locator("[data-menu-room] h3")).toHaveText(["Menu kitchen", "Menu living room", "Menu hall", "No room"]);
    // 1080 wide is five tiles across (the portrait wall panel); 1920 is at least six.
    const across = await columns(content(page).locator('[data-menu-room="menu-r1"]'));
    if (width === 1920) expect(across).toBeGreaterThanOrEqual(expectedColumns);
    else expect(across).toBe(expectedColumns);
    expect(await smallTargets(page)).toEqual([]);
    expect(await overflow(page)).toEqual([]);
    await shoot(page, `${tag}-all`);

    await pickTab(page, "Menu kitchen");
    await expect(content(page).locator("[data-tile]")).toHaveCount(6);
    expect(await smallTargets(page)).toEqual([]);
    await shoot(page, `${tag}-room`);

    await pickTab(page, "No room");
    await expect(content(page).locator("[data-tile]")).toHaveCount(2);
    await shoot(page, `${tag}-noroom`);

    // A tap on a tile opens its detail sheet, headed by the room; Escape takes it away again.
    await pickTab(page, "Menu kitchen");
    await content(page).getByRole("button", { name: "kitchen temp", exact: true }).click();
    const detail = page.locator('[role="dialog"]:not(#lights-control-panel)');
    await expect(detail).toBeVisible();
    await expect(detail.getByText("Menu kitchen", { exact: true })).toBeVisible();
    await shoot(page, `${tag}-detail`);
    await expect(detail).toContainText("kitchen temp");
    await page.keyboard.press("Escape");
    await expect(detail).toBeHidden();
    // Only the detail sheet: the menu stays open under it, until a second Escape.
    await expect(content(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet(page)).toBeHidden();
  }
  expect(hits.states).toBeGreaterThan(0);
  expect(hits.catalogue).toBeGreaterThan(0);
  expect(hits.rooms).toBeGreaterThan(0);
  expect(hits.settings).toBeGreaterThan(0);
});
