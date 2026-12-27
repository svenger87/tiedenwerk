import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isOver } from "../src/lib/home-data";
import { builtInHome } from "../src/lib/layouts/built-in";
import { gridFor } from "../src/lib/layouts/grid";
import { homeArea } from "../src/lib/layouts/home-area";
import { homeMin } from "../src/lib/layouts/home-size";
import { rescaleItems } from "../src/lib/layouts/rescale";
import type { HomeLayoutItem } from "../src/lib/layouts/types";
import { leftOut } from "../src/lib/layouts/usage";
import { collides } from "../src/lib/layouts/validate";
import { HOME_WIDGETS, SAVER_WIDGETS } from "../src/lib/layouts/widgets";

/**
 * A designed Home on a screen of another size (#912): it keeps the cards it
 * can by taking height from the boxes that have some to spare, and Settings
 * names what is still left out. With the small rules beside it: when an
 * appointment is over, and a name for every widget the editor offers.
 */

type Size = readonly [number, number];
const area = ([w, h]: Size) => homeArea(w, h);
const grid = (s: Size) => gridFor(area(s).width, area(s).height)!;
const homeOf = (s: Size) => builtInHome(area(s).width, area(s).height);
const redraw = (items: HomeLayoutItem[], from: Size, to: Size) => rescaleItems(items, grid(from), grid(to), "home");

test("a landscape Home keeps all its cards on a tablet of another shape", () => {
  const src = homeOf([1920, 1080]);
  const out = redraw(src, [1920, 1080], [1180, 820]);
  expect(out.dropped).toEqual([]);
  expect(out.items.map((i) => i.id)).toEqual(src.map((i) => i.id));
});

test("a portrait Home keeps all its cards on a slightly shorter screen: the clock gives up the height", () => {
  const src = homeOf([1080, 1920]);
  const out = redraw(src, [1080, 1920], [1080, 1800]);
  expect(out.dropped).toEqual([]);
  const clock = (items: HomeLayoutItem[]) => items.find((i) => i.id === "clock")!.h;
  expect(clock(out.items)).toBeLessThan(clock(src));
});

test("where a screen really has no room, the clock block stays and the lowest cards go", () => {
  const src = homeOf([1080, 1920]);
  const out = redraw(src, [1080, 1920], [800, 1280]);
  expect(out.dropped.sort()).toEqual(["messages", "tasks"]);
});

test("the layout's own size and one with the same rows are drawn exactly as saved", () => {
  for (const [from, to] of [[[1080, 1920], [1080, 1920]], [[1920, 1080], [1920, 1080]], [[1080, 1920], [720, 1280]], [[1920, 1080], [1280, 720]]] as const) {
    const src = homeOf(from);
    expect(redraw(src, from, to)).toEqual({ items: src, dropped: [] });
  }
});

test("on every pair of sizes nothing overlaps, leaves the grid or falls below its height, and every box is drawn or listed", () => {
  const sizes: Size[] = [[1920, 1080], [1280, 800], [1366, 768], [1180, 820], [1024, 768], [1080, 1920], [820, 1180], [768, 1024], [800, 1280], [1080, 1800], [600, 1024]];
  for (const from of sizes) {
    for (const to of sizes) {
      if (grid(from).cellRows === grid(to).cellRows || from[0] > from[1] !== to[0] > to[1]) continue;
      const src = homeOf(from);
      const { items, dropped } = redraw(src, from, to);
      const name = `${from.join("x")} on ${to.join("x")}`;
      expect([...items.map((i) => i.id), ...dropped].sort(), name).toEqual(src.map((i) => i.id).sort());
      for (const [n, i] of items.entries()) {
        expect(i.y + i.h, `${name}: ${i.id}`).toBeLessThanOrEqual(grid(to).rows);
        expect(i.h, `${name}: ${i.id}`).toBeGreaterThanOrEqual(homeMin(i.widget, i.text, area(to).width, area(to).height).h);
        expect(items.slice(n + 1).filter((o) => collides(i, o)).map((o) => o.id), `${name}: ${i.id}`).toEqual([]);
      }
    }
  }
});

test("Settings names what the screen leaves out of Home, apart from the screensaver", () => {
  const layout = { width: 1080, height: 1920, screensaver: [], home: homeOf([1080, 1920]) };
  expect(leftOut(layout, { width: 800, height: 1280 })!.home.map((i) => i.widget).sort()).toEqual(["messages", "tasks"]);
  expect(leftOut(layout, { width: 1080, height: 1920 })).toEqual({ screensaver: [], home: [] });
  // A phone draws no layout at all.
  expect(leftOut(layout, { width: 390, height: 844 })).toBeNull();
});

test("an appointment is over at its end, an all-day one not on its day", () => {
  const at = Date.parse("2026-12-20T14:50:00Z");
  expect(isOver({ start_at: "2026-12-20T07:00:00Z", end_at: "2026-12-20T08:00:00Z" }, at)).toBe(true);
  expect(isOver({ start_at: "2026-12-20T14:00:00Z", end_at: "2026-12-20T15:00:00Z" }, at)).toBe(false);
  expect(isOver({ start_at: "2026-12-20T14:00:00Z", end_at: "2026-12-20T14:50:00Z" }, at)).toBe(true);
  expect(isOver({ start_at: "2026-12-20T14:00:00Z", end_at: null }, at)).toBe(true);
  expect(isOver({ start_at: "2026-12-20T00:00:00Z", end_at: "2026-12-20T00:00:00Z", all_day: true }, at)).toBe(false);
});

test("every widget the editor offers has a name in every language", () => {
  for (const lang of ["de", "en", "fr", "zh"]) {
    const editor = JSON.parse(readFileSync(join(__dirname, "..", "messages", `${lang}.json`), "utf8")).settings.layouts.editor;
    expect(Object.keys(HOME_WIDGETS).filter((k) => !editor.homeWidgets[k]), `${lang}, Home`).toEqual([]);
    expect(Object.keys(SAVER_WIDGETS).filter((k) => !editor.widgets[k]), `${lang}, screensaver`).toEqual([]);
  }
});
