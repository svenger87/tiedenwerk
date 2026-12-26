import { test, expect } from "@playwright/test";
import { cookingHeld, holdWhileCooking } from "../src/lib/cooking-hold";
import { screensaverAllowed } from "../src/lib/screensaver-gate";

/**
 * Cooking mode keeps the screensaver and the walk back to Home away
 * (providers.tsx), but not for ever: a recipe left open after the meal lets
 * the screen go idle again. What the screen does with it is checked in a
 * browser by cooking-live.spec.ts.
 */
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("held while the cooking view is open, let go when it closes", () => {
  const stop = holdWhileCooking(new EventTarget());
  expect(cookingHeld()).toBe(true);
  stop();
  stop();
  expect(cookingHeld()).toBe(false);
});

test("a forgotten recipe lets go, and a touch takes the hold again", async () => {
  const screen = new EventTarget();
  const stop = holdWhileCooking(screen, 40);
  await expect.poll(cookingHeld).toBe(false);
  screen.dispatchEvent(new Event("pointerdown"));
  expect(cookingHeld()).toBe(true);
  stop();
  expect(cookingHeld()).toBe(false);
  // Closed: a touch elsewhere in the app holds nothing.
  screen.dispatchEvent(new Event("pointerdown"));
  expect(cookingHeld()).toBe(false);
});

test("each touch starts the wait again", async () => {
  const screen = new EventTarget();
  const stop = holdWhileCooking(screen, 400);
  for (let i = 0; i < 4; i++) {
    await wait(150);
    screen.dispatchEvent(new Event("keydown"));
  }
  expect(cookingHeld()).toBe(true);
  stop();
});

test("a screen somebody cooks from is not idle enough for the screensaver", () => {
  const quiet = { isIdle: true, skipPath: false, handheld: false, ringingTimer: false, takeoverMessage: false, pendingAssistantActions: 0 };
  expect(screensaverAllowed(quiet)).toBe(true);
  expect(screensaverAllowed({ ...quiet, cooking: true })).toBe(false);
});
