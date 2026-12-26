import { test, expect } from "@playwright/test";
import { REMEASURE_MS, createServerClock } from "../src/lib/server-clock";

/**
 * How far a page's clock is from the server's, over the weeks a wall screen
 * stays open. A Raspberry Pi has no clock of its own: it can load the page
 * with the wrong time and set it from the network a moment later.
 */

const SERVER = Date.UTC(2026, 11, 26, 12, 0, 0);

/** A browser `skew` ms away from the server, whose clock can be set. */
function browser(skew: number) {
  const state = { up: 1_000, skew, online: true, asked: 0 };
  const now = () => SERVER + state.up + state.skew;
  const clock = createServerClock({
    now,
    monotonic: () => state.up,
    measure: async () => {
      state.asked++;
      if (!state.online) throw new TypeError("Failed to fetch");
      return SERVER + state.up - now();
    },
  });
  /** What the page takes for the server's time, against the real one. */
  const error = () => now() + clock.offset() - (SERVER + state.up);
  return { state, clock, error };
}

test("a clock set after the page loaded is measured against again", async () => {
  const b = browser(-3 * 24 * 3600_000);
  await b.clock.check();
  expect(b.error()).toBe(0);
  b.state.skew = 0;
  b.state.up += 30_000;
  expect(b.error()).toBe(3 * 24 * 3600_000);
  await b.clock.check();
  expect(b.error()).toBe(0);
});

test("a failed measurement is tried again, and keeps the last offset meanwhile", async () => {
  const b = browser(120_000);
  b.state.online = false;
  await b.clock.check();
  expect(b.clock.offset()).toBe(0);
  b.state.online = true;
  await b.clock.check();
  expect(b.error()).toBe(0);

  b.state.online = false;
  b.state.up += REMEASURE_MS;
  await b.clock.check();
  expect(b.clock.offset()).toBe(-120_000);
});

test("it asks once while nothing changes, and again after an hour", async () => {
  const b = browser(0);
  for (let i = 0; i < 10; i++) {
    await b.clock.check();
    b.state.up += 30_000;
  }
  expect(b.state.asked).toBe(1);
  b.state.up += REMEASURE_MS;
  // Drifted by less than a jump at a time, by more than the header's second in all.
  b.state.skew = 1_900;
  await b.clock.check();
  expect(b.state.asked).toBe(2);
  expect(b.error()).toBe(0);
});

test("a difference within the header's whole second does not move the countdown", async () => {
  const b = browser(0);
  let told = 0;
  b.clock.subscribe(() => told++);
  await b.clock.check();
  b.state.up += REMEASURE_MS;
  b.state.skew = 900;
  await b.clock.check();
  expect(b.state.asked).toBe(2);
  expect(b.clock.offset()).toBe(0);
  expect(told).toBe(0);
});

test("callers asking at the same time share one measurement and hear of the change", async () => {
  const b = browser(5_000);
  let told = 0;
  b.clock.subscribe(() => told++);
  const off = b.clock.subscribe(() => told++);
  await Promise.all([b.clock.check(), b.clock.check()]);
  expect(b.state.asked).toBe(1);
  expect(told).toBe(2);
  off();
  b.state.skew = 60_000;
  await b.clock.check();
  expect(told).toBe(3);
});
