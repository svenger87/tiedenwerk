import { expect, test } from "@playwright/test";
import { act, createElement } from "react";
import { NextIntlClientProvider } from "next-intl";
import { domRender, type DomRender } from "./helpers/dom-render";

/**
 * The moving scenes step down on a device whose frames stay late
 * (lib/effects-effort.ts), on synthetic frames: what is a slow device, what
 * is not, what is remembered, and the line in Settings. The scene itself in
 * a browser: effects-effort-ui.spec.ts.
 */
type Effort = typeof import("../src/lib/effects-effort");
let dom: DomRender;
let effort: Effort;

/** The module as a page that has just loaded has it. */
function load(): Effort {
  for (const id of Object.keys(require.cache)) if (/effects-effort/.test(id) && !/\/e2e\//.test(id)) delete require.cache[id];
  return (effort = require("../src/lib/effects-effort") as Effort);
}

test.beforeEach(async () => {
  dom = await domRender();
  (globalThis as { localStorage?: Storage }).localStorage = dom.window.localStorage;
  dom.window.localStorage.clear();
  load();
});
test.afterEach(async () => {
  await dom.render(null);
  dom.window.localStorage.clear();
  dom.close();
});

/** Draws for `seconds`, `gap(i)` ms apart, as the scene does; returns the time after. */
function play(meter: ReturnType<Effort["frameMeter"]>, from: number, seconds: number, gap: (i: number) => number): number {
  let now = from;
  for (let i = 0; now < from + seconds * 1000; i++) {
    now += gap(i);
    meter.drawn(now);
  }
  return now;
}
const begun = (at = 0) => {
  const meter = effort.frameMeter();
  meter.begin(at);
  return meter;
};

test.describe("a device that keeps up is left alone", () => {
  for (const [what, gap] of [
    ["thirty frames a second", () => 33.4],
    ["a screen of 24 Hz", () => 41.7],
    ["a screen of 40 Hz, where every second frame is drawn", () => 50],
    ["a list that loads: one long frame in three", (i: number) => (i % 3 ? 33.4 : 180)],
  ] as const) {
    test(what, () => {
      play(begun(), 0, 180, gap);
      expect(effort.effortLevel()).toBe(0);
      expect(dom.window.localStorage.getItem(effort.EFFECTS_STORAGE_KEY)).toBeNull();
    });
  }

  test("a page that takes ten seconds to load", () => {
    const meter = begun();
    const now = play(meter, 0, 9.5, () => 200);
    play(meter, now, 60, () => 33.4);
    expect(effort.effortLevel()).toBe(0);
  });

  test("slow for ten seconds, again and again, but never for longer", () => {
    const meter = begun();
    let now = 0;
    for (let i = 0; i < 6; i++) {
      now = play(meter, now, 10, () => 80);
      now = play(meter, now, 10, () => 33.4);
    }
    expect(effort.effortLevel()).toBe(0);
  });

  test("a screen that is switched off: one frame a second", () => {
    play(begun(), 0, 600, () => 1000);
    expect(effort.effortLevel()).toBe(0);
  });
});

test("one that stays late goes down one step at a time, and stops at a still picture", () => {
  const meter = begun();
  // Loading (10 s) and three findings of 5 s.
  let now = play(meter, 0, 24, () => 70);
  expect(effort.effortLevel()).toBe(0);
  now = play(meter, now, 3, () => 70);
  expect(effort.effortLevel()).toBe(1);
  // Each step gets its chance: the next needs findings of its own.
  now = play(meter, now, 14, () => 70);
  expect(effort.effortLevel()).toBe(1);
  now = play(meter, now, 6, () => 70);
  expect(effort.effortLevel()).toBe(2);
  // Fifteen pictures a second are what step 2 asks for.
  now = play(meter, now, 60, () => 70);
  expect(effort.effortLevel()).toBe(2);
  now = play(meter, now, 20, () => 140);
  expect(effort.effortLevel()).toBe(3);
  play(meter, now, 60, () => 500);
  expect(effort.effortLevel()).toBe(3);
});

test("one so slow that it stops for a second now and then goes down all the same", () => {
  play(begun(), 0, 70, (i) => (i % 8 ? 110 : 1500));
  expect(effort.effortLevel()).toBeGreaterThan(0);
});

test("two scenes on one page are one step, not two", () => {
  const [weather, creatures] = [begun(), begun()];
  let now = 0;
  while (effort.effortLevel() === 0 && now < 60_000) {
    now += 70;
    weather.drawn(now);
    creatures.drawn(now + 1);
  }
  expect(now).toBeLessThan(30_000);
  for (let i = 0; i < 20; i++) {
    now += 70;
    weather.drawn(now);
    creatures.drawn(now + 1);
  }
  expect(effort.effortLevel()).toBe(1);
});

test("the device remembers its step; full effects chosen by the family stay, however slow it is", () => {
  play(begun(), 0, 30, () => 70);
  expect(load().effortLevel()).toBe(1);
  effort.chooseFullEffects();
  expect(load().effectsState()).toEqual({ level: 0, full: true });
  play(begun(), 0, 120, () => 200);
  expect(effort.effortLevel()).toBe(0);
  effort.chooseMeasuredEffects();
  expect(load().effectsState()).toEqual({ level: 0, full: false });
  play(begun(), 0, 30, () => 70);
  expect(effort.effortLevel()).toBe(1);
  dom.window.localStorage.setItem(effort.EFFECTS_STORAGE_KEY, "nonsense");
  expect(load().effectsState()).toEqual({ level: 0, full: false });
});

test("half of a visitor's parts, and never none", () => {
  const { fewerParts } = require("../src/lib/festivals/visitors") as typeof import("../src/lib/festivals/visitors");
  const spec = (more: object) => fewerParts(more as never) as unknown as Record<string, unknown>;
  expect(spec({ archetype: "drift", count: 24 }).count).toBe(12);
  expect(spec({ archetype: "rise", count: 1 }).count).toBe(1);
  expect(spec({ archetype: "fireworks", shells: 5 }).sparks).toBe(18);
  expect(spec({ archetype: "fly", size: 3 })).toEqual({ archetype: "fly", size: 3 });
});

test("Settings says so on that device, and has the way back; nothing on one that keeps up or stands still by choice", async () => {
  const { EffectsEffortNote } = require("../src/components/settings/effects-effort-note") as typeof import("../src/components/settings/effects-effort-note");
  const show = () =>
    dom.render(createElement(NextIntlClientProvider, { locale: "de", messages: require("../messages/de.json"), timeZone: "Europe/Berlin" } as never, createElement(EffectsEffortNote)));
  const text = () => dom.document.body.textContent ?? "";
  const press = async () => {
    await act(async () => dom.document.querySelector("button")!.click());
  };
  await show();
  expect(text()).toBe("");
  await act(async () => void play(begun(), 0, 30, () => 70));
  expect(text()).toContain("weniger Flocken");
  await press();
  expect(text()).toContain("immer die vollen Effekte");
  expect(effort.effectsState().full).toBe(true);
  await press();
  expect(text()).toBe("");
  await act(async () => {
    play(begun(), 0, 30, () => 70);
    dom.window.localStorage.setItem("tiedenwerk_motion", "reduced");
    dom.window.dispatchEvent(new dom.window.CustomEvent("tiedenwerk:motion-change"));
  });
  expect(text()).toBe("");
});
