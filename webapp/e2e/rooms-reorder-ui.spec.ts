import { test, expect, type Page } from "@playwright/test";
import { establishSession } from "./session";

/**
 * Settings → Rooms: the order changes with the grip alone, by drag or with
 * the arrow keys. The whole card used to be the handle, so there was no way
 * without a pointer, and a finger that wanted to scroll the list moved a room
 * (#915). The rooms API is stubbed; no real room is touched.
 */
const FAMILY_CODE = process.env.FAMILY_CODE ?? "";
test.skip(!FAMILY_CODE, "needs FAMILY_CODE and a running stack");
test.use({ serviceWorkers: "block", locale: "en-US" });

async function open(page: Page) {
  test.setTimeout(120_000);
  const rooms = ["Kitchen", "Bath", "Office"].map((name, position) => ({
    id: `room-${position}`, family_id: "f", name, icon: "home", color: null, position,
  }));
  const saved: string[] = [];
  await page.route(/\/api\/rooms(\/|\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() === "PATCH") {
      const id = new URL(request.url()).pathname.split("/").at(-1);
      const room = rooms.find((r) => r.id === id)!;
      Object.assign(room, { position: request.postDataJSON().position });
      saved.push(`${room.name}:${room.position}`);
      return route.fulfill({ json: { room } });
    }
    return route.fulfill({ json: { rooms: [...rooms].sort((a, b) => a.position - b.position) } });
  });
  await establishSession(page, FAMILY_CODE, "claude-rooms-reorder");
  // WebKit: the app's own second navigation to /join can interrupt this one (#378).
  await expect(() => page.goto("/settings/homeassistant/rooms", { waitUntil: "domcontentloaded" })).toPass({ timeout: 60_000 });
  await expect(page.locator("main h3")).toHaveText(["Kitchen", "Bath", "Office"], { timeout: 60_000 });
  // The client navigates to the same address once more shortly after a load.
  await page.waitForTimeout(2_500);
  return saved;
}

test("the arrow keys on a room's grip move it and save the order", async ({ page }) => {
  const saved = await open(page);
  const grip = page.getByRole("button", { name: "Reorder Kitchen" });
  await grip.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("main h3")).toHaveText(["Bath", "Kitchen", "Office"]);
  await expect.poll(() => [...saved].sort()).toEqual(["Bath:0", "Kitchen:1"]);
  // The grip keeps the focus, so the next press goes on from here.
  await expect(grip).toBeFocused();
  await expect(grip).not.toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("main h3")).toHaveText(["Bath", "Office", "Kitchen"]);
  await expect.poll(() => saved.slice(2).sort()).toEqual(["Kitchen:2", "Office:1"]);
});

test("a swipe on the card scrolls; only the grip drags", async ({ page }) => {
  const saved = await open(page);
  const name = page.locator("main h3").first();
  // `pan-x` on the card or around it is what kept a finger from scrolling.
  const touch = await name.evaluate((el) => {
    const found: string[] = [];
    for (let n: Element | null = el; n && n.tagName !== "MAIN"; n = n.parentElement) found.push(getComputedStyle(n).touchAction);
    return found;
  });
  expect(touch.filter((t) => t !== "auto")).toEqual([]);

  const drag = async (from: { x: number; y: number }) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(from.x, from.y + i * 10);
    await page.mouse.up();
  };
  const at = (await name.boundingBox())!;
  await drag({ x: at.x + 10, y: at.y + at.height / 2 });
  await expect(page.locator("main h3")).toHaveText(["Kitchen", "Bath", "Office"]);
  expect(saved).toEqual([]);

  const grip = (await page.getByRole("button", { name: "Reorder Kitchen" }).boundingBox())!;
  expect(Math.min(grip.width, grip.height)).toBeGreaterThanOrEqual(44);
  await drag({ x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 });
  await expect(page.locator("main h3").first()).toHaveText("Bath");
  await expect.poll(() => saved.length).toBeGreaterThan(0);
});
