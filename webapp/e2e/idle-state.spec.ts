import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { idleState, PRESENCE_STALE_MS, type IdleInput } from "../src/lib/idle-state";

/**
 * When a wall screen counts as idle (lib/idle-state.ts), and the one number
 * that has to agree with the presence senders (#888).
 */

const base: IdleInput = {
  now: 100_000,
  lastSomebody: 100_000,
  sensorLive: false,
  detected: false,
  timeout: 60_000,
  presenceTimeout: 30_000,
};

test("without a sensor, the idle timeout counts from the last touch", () => {
  expect(idleState({ ...base, now: base.now + 59_000 })).toEqual({ idle: false, recheckIn: 1_000 });
  expect(idleState({ ...base, now: base.now + 60_000 })).toEqual({ idle: true, recheckIn: null });
});

test("Screensaver: off never goes idle and sets no timer", () => {
  for (const timeout of [Infinity, 0, -1, NaN]) {
    expect(idleState({ ...base, timeout, now: base.now + 1e9 })).toEqual({ idle: false, recheckIn: null });
  }
});

test("a sensor that sees somebody keeps the screen awake; nobody, it waits the presence timeout", () => {
  expect(idleState({ ...base, sensorLive: true, detected: true, now: base.now + 1e9 })).toEqual({ idle: false, recheckIn: null });
  expect(idleState({ ...base, sensorLive: true, now: base.now + 10_000 })).toEqual({ idle: false, recheckIn: 20_000 });
  expect(idleState({ ...base, sensorLive: true, now: base.now + 30_000 })).toEqual({ idle: true, recheckIn: null });
  // No grace period: at once.
  expect(idleState({ ...base, sensorLive: true, presenceTimeout: 0 })).toEqual({ idle: true, recheckIn: null });
});

test("once idle, a quiet sensor, a failed poll or a server restart leaves it idle; a new sign of somebody ends it", () => {
  const idleSince = base.now + 30_000;
  const later = { ...base, now: base.now + 40_000, idleSince };
  // Fell back to the idle timeout (no live sensor), which has 80 s to go: still idle.
  expect(idleState({ ...later, sensorLive: false })).toEqual({ idle: true, recheckIn: null });
  expect(idleState({ ...later, sensorLive: true, detected: false })).toEqual({ idle: true, recheckIn: null });
  // Somebody seen, or a touch after it went idle: awake.
  expect(idleState({ ...later, sensorLive: true, detected: true }).idle).toBe(false);
  expect(idleState({ ...later, lastSomebody: later.now }).idle).toBe(false);
  // "Screensaver: off" wakes it too.
  expect(idleState({ ...later, timeout: Infinity }).idle).toBe(false);
});

/**
 * A sensor that reports "nobody" every `every` ms, polled every 3 s like
 * usePresence, against the screen's idle decision. Returns the ms from the
 * first "nobody" to idle, or null if it never got there in `horizon`.
 */
function simulate({ every, staleMs, detected = false, horizon = 600_000 }: { every: number; staleMs: number; detected?: boolean; horizon?: number }) {
  // The last sign of somebody, as the hook keeps it: just before the first
  // report, and at every poll that hears "somebody" from a live sensor.
  let lastSomebody = 0;
  for (let now = 0; now <= horizon; now += 3_000) {
    const lastReport = Math.floor(now / every) * every;
    const sensorLive = now - lastReport <= staleMs;
    if (sensorLive && detected) lastSomebody = now;
    const state = idleState({ ...base, now, lastSomebody, sensorLive, detected, timeout: 120_000, presenceTimeout: 30_000 });
    if (state.idle) return now;
  }
  return null;
}

test("a sensor reporting every 15 s, read with the old 10 s staleness, still reaches idle (#888)", () => {
  // Counting from the last sign of somebody, the switches between the sensor
  // and the idle timer no longer restart the wait: it ends at 30 s.
  expect(simulate({ every: 15_000, staleMs: 10_000 })).toBe(30_000);
  expect(simulate({ every: 15_000, staleMs: PRESENCE_STALE_MS })).toBe(30_000);
});

test("somebody reported every 15 s, with the old 10 s staleness, is never put to sleep", () => {
  expect(simulate({ every: 15_000, staleMs: 10_000, detected: true })).toBeNull();
  expect(simulate({ every: 15_000, staleMs: PRESENCE_STALE_MS, detected: true })).toBeNull();
});

/** Each presence sender's resend interval, in seconds, read from its source. */
function senderIntervals(): Record<string, number> {
  const root = path.resolve(__dirname, "../..");
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");
  const py = (file: string) => Number(/^REPORT_EVERY\s*=\s*(\d+)/m.exec(read(file))?.[1]);
  const rs = Number(/const REPORT_EVERY: Duration = Duration::from_secs\((\d+)\)/.exec(read("desktop/src-tauri/src/radar.rs"))?.[1]);
  return {
    "kiosk/presence-sensor-linux.py": py("kiosk/presence-sensor-linux.py"),
    "kiosk/presence-sensor-windows.py": py("kiosk/presence-sensor-windows.py"),
    "desktop/src-tauri/src/radar.rs": rs,
  };
}

test("a sensor is called stale only after it missed two reports in a row", () => {
  const intervals = senderIntervals();
  for (const [file, seconds] of Object.entries(intervals)) {
    expect(seconds, `REPORT_EVERY in ${file}`).toBeGreaterThan(0);
    // Two resends plus the screen's 3 s poll: one lost POST is not "no sensor".
    expect(PRESENCE_STALE_MS, `PRESENCE_STALE_MS against ${file}`).toBeGreaterThanOrEqual(2 * seconds * 1000 + 3_000);
  }
});
