import { test, expect } from "@playwright/test";
import { act, createElement } from "react";
import { useIdleTimeout } from "../src/hooks/use-idle-timeout";
import { domRender, type DomRender } from "./helpers/dom-render";

/*
  useIdleTimeout across renders, on a clock this spec moves (#888).

  The presence sensors resend their state every 15 s, and /api/presence
  called a report older than 10 s stale: for a few seconds of every fifteen
  the hook was told there was no sensor. It restarted both countdowns on each
  of those switches, and the screensaver never came. Here the sensor flaps
  the same way, and the hook must still go idle after its 30 s. Once idle it
  must stay so when the sensor goes quiet, until somebody is seen or touches.
*/

type Options = Parameters<typeof useIdleTimeout>[0];

function Probe(props: { options: Options }) {
  const { isIdle } = useIdleTimeout(props.options);
  return createElement("div", { id: "probe", "data-idle": String(isIdle) });
}

let dom: DomRender;
let now = 0;
let nextId = 1;
const timers = new Map<number, { at: number; fn: () => void }>();
const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, now: performance.now };

/**
 * The fake clock is the hook's alone: Playwright keeps its own test timeout
 * on the same global setTimeout, and a fake one would fire it as soon as the
 * spec's clock passed a minute. So a call is faked only when the hook made it.
 */
const fromHook = () => /use-idle-timeout/.test(new Error().stack ?? "");

test.beforeEach(async () => {
  now = 0;
  timers.clear();
  dom = await domRender();
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    if (!fromHook()) return real.setTimeout(fn, ms, ...rest);
    const id = 1_000_000_000 + nextId++;
    timers.set(id, { at: now + Math.max(0, Number(ms) || 0), fn });
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => {
    if (!timers.delete(id)) real.clearTimeout(id);
  }) as unknown as typeof clearTimeout;
  Object.defineProperty(performance, "now", {
    value: () => (fromHook() ? now : real.now.call(performance)),
    configurable: true,
    writable: true,
  });
});

test.afterEach(() => {
  dom.close();
  globalThis.setTimeout = real.setTimeout;
  globalThis.clearTimeout = real.clearTimeout;
  Object.defineProperty(performance, "now", { value: real.now, configurable: true, writable: true });
});

/** Moves the clock on by `ms`, running every timer that falls due, in order. */
async function advance(ms: number) {
  const end = now + ms;
  for (;;) {
    const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
    if (!next) break;
    timers.delete(next[0]);
    now = next[1].at;
    await act(async () => next[1].fn());
  }
  now = end;
}

const render = (options: Options) => dom.render(createElement(Probe, { options }));
const idle = () => dom.document.getElementById("probe")!.getAttribute("data-idle") === "true";
const touch = () => act(async () => void dom.window.dispatchEvent(new dom.window.MouseEvent("mousemove")));

const SENSOR = { timeout: 120_000, presenceTimeout: 30_000 };
/** The sensor as the screen saw it on main: live for 10 s of every 15, stale for the rest. */
const liveAt = (ms: number) => ms % 15_000 < 10_000;

test("a sensor reporting nobody every 15 s, stale for 5 s of each, still puts the screen to sleep at 30 s", async () => {
  let wentIdleAt: number | null = null;
  for (let t = 0; t <= 120_000; t += 1_000) {
    await render({ ...SENSOR, presenceEnabled: liveAt(t), presenceDetected: false });
    await advance(0);
    if (idle()) {
      wentIdleAt = t;
      break;
    }
    await advance(1_000);
  }
  expect(wentIdleAt, "ms from the first report of nobody to idle").not.toBeNull();
  expect(wentIdleAt!).toBeGreaterThanOrEqual(30_000);
  expect(wentIdleAt!).toBeLessThanOrEqual(31_000);
});

test("somebody reported every 15 s, with the same gaps, keeps the screen awake", async () => {
  for (let t = 0; t <= 300_000; t += 1_000) {
    await render({ ...SENSOR, presenceEnabled: liveAt(t), presenceDetected: liveAt(t) });
    await advance(1_000);
    expect(idle(), `asleep at ${t / 1000} s with somebody there`).toBe(false);
  }
});

test("idle stays idle when the sensor goes quiet, until somebody touches the screen", async () => {
  await render({ ...SENSOR, presenceEnabled: true, presenceDetected: false });
  await advance(31_000);
  expect(idle(), "asleep after the 30 s").toBe(true);
  // The sensor dies, a poll fails or the server restarts: stale, no sensor.
  await render({ ...SENSOR, presenceEnabled: false, presenceDetected: false });
  for (let i = 0; i < 10; i++) {
    await advance(10_000);
    expect(idle(), `still asleep ${31 + (i + 1) * 10} s in, the sensor quiet`).toBe(true);
  }
  // And back with nobody: still asleep.
  await render({ ...SENSOR, presenceEnabled: true, presenceDetected: false });
  await advance(5_000);
  expect(idle()).toBe(true);
  // A touch wakes it.
  await touch();
  await advance(0);
  expect(idle(), "awake after a touch").toBe(false);
});

test("a sensor seeing somebody wakes the screen at once", async () => {
  await render({ ...SENSOR, presenceEnabled: true, presenceDetected: false });
  await advance(31_000);
  expect(idle()).toBe(true);
  await render({ ...SENSOR, presenceEnabled: true, presenceDetected: true });
  expect(idle()).toBe(false);
});

test("without a sensor, idle after the timeout from the last touch, and a touch wakes it", async () => {
  await render({ timeout: 60_000 });
  await advance(40_000);
  await touch();
  await advance(59_000);
  expect(idle(), "59 s after the touch").toBe(false);
  await advance(1_000);
  expect(idle(), "60 s after the touch").toBe(true);
  await touch();
  await advance(0);
  expect(idle()).toBe(false);
});

test("Screensaver: off never goes idle", async () => {
  await render({ timeout: Infinity });
  await advance(10 * 60_000);
  expect(idle()).toBe(false);
});
