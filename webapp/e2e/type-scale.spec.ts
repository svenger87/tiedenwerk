import { test, expect } from "@playwright/test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { TYPE } from "../src/components/type-scale";

/*
  One type scale for the redesigned pages (src/components/type-scale.ts).

  The owner, 2026-12-11: "We still have inconsistent font sizes on the
  redesigned pages." Measured before the fix, the same role came in up to five
  sizes: a section heading was 13px uppercase on Aufgaben, Einkauf, Geburtstage
  and Fotos, 14px on Mahlzeiten, 16px in the Kalender, 18px on Belohnungen and
  the Home Assistant pages, 20px on Stundenplan and in a recipe; and the
  kitchen wall stepped Stundenplan, Kalender and Einkauf up again to 20-30px.

  This reads the sources of the pages in scope and fails when one of them
  picks its own size again:

    1. no wall-only, kiosk-only or portrait-only type step, and no breakpoint
       type step (`md:text-lg`): every screen gets the same sizes;
    2. every h2/h3 takes its size from TYPE (or is sr-only), never a raw
       `text-*` size or `.text-kiosk-label`;
    3. nothing above `text-lg` outside the listed exceptions (hero figures,
       cooking mode).

  Static on purpose, so it runs in the `unit` project with no server: the
  measured sizes are in the PR, and the classes are what a regression changes.
*/

const SRC = resolve(__dirname, "../src");

/** The pages of the type-scale pass and the components only they render. */
const SCOPE = [
  "app/todos",
  "app/meals",
  "app/birthdays",
  "app/recipes/page.tsx",
  "app/recipes/[id]/page.tsx",
  "app/shopping",
  "app/rewards",
  "app/calendar",
  "app/schedule",
  "app/photos",
  "app/home-automation",
  "app/energy",
  "app/vehicles",
  "components/calendar",
  "components/schedule",
  "components/recipes/recipe-ingredient-list.tsx",
  "components/home-assistant/room-status.tsx",
  "components/home-assistant/room-shortcuts.tsx",
  "plugins/energy/components",
  "plugins/energy/drivers/generic-ha-energy.tsx",
  "plugins/vehicles/components/vehicle-card.tsx",
  "plugins/vehicles/components/vehicle-compact.tsx",
  "plugins/vehicles/components/vehicle-history.tsx",
];

/**
 * Sizes above the scale that are meant: a figure that is the point of its
 * card, or the cooking mode, which is read from the stove on every screen.
 * Each entry names the file and a snippet of the line it allows.
 */
const ALLOWED_LARGE: { file: string; snippet: string; why: string }[] = [
  { file: "app/rewards/page.tsx", snippet: 'data-testid="creature-name"', why: "the creature's name over its picture" },
  { file: "app/rewards/page.tsx", snippet: 'data-testid="stage-name"', why: "the stage, the card's headline figure" },
  { file: "app/recipes/[id]/page.tsx", snippet: "md:text-xl\">{recipe.title}", why: "cooking mode's bar" },
  { file: "app/recipes/[id]/page.tsx", snippet: 'id="cook-ingredients"', why: "cooking mode" },
  { file: "app/recipes/[id]/page.tsx", snippet: 'id="cook-steps"', why: "cooking mode" },
  { file: "app/recipes/[id]/page.tsx", snippet: "text-left text-lg transition-opacity md:text-xl", why: "cooking mode's ingredient ticks" },
  { file: "app/recipes/[id]/page.tsx", snippet: "text-xl leading-relaxed md:text-2xl", why: "cooking mode's steps" },
  { file: "app/todos/todo-row.tsx", snippet: "{task.icon}", why: "the to-do's emoji, not text" },
  { file: "plugins/vehicles/components/vehicle-card.tsx", snippet: 'data-testid="vehicle-battery"', why: "the battery figure" },
  { file: "plugins/vehicles/components/vehicle-card.tsx", snippet: "text-3xl font-semibold tabular-nums", why: "the range figure" },
  { file: "plugins/vehicles/components/vehicle-compact.tsx", snippet: 'data-testid="vehicle-compact-battery"', why: "the battery figure" },
  { file: "plugins/vehicles/components/vehicle-history.tsx", snippet: "text-2xl font-semibold tabular-nums", why: "the session's figures" },
  { file: "plugins/energy/components/energy-now-line.tsx", snippet: 'size === "page" ? "text-lg font-medium leading-relaxed sm:text-xl"', why: "the energy page's one-sentence summary, the bar's own" },
];

/**
 * Breakpoint steps that stay: the cooking mode (see ALLOWED_LARGE), the
 * month and week grids' dates and hours, whose phone cells are 48px wide, and
 * the meal sheet's four meal types side by side on a 390px phone.
 */
const ALLOWED_STEP: { file: string; snippet: string }[] = [
  { file: "components/calendar/month-view.tsx", snippet: '${wall ? "size-9" : "size-5 sm:size-6"} text-3xs sm:text-xs' },
  { file: "components/calendar/week-view.tsx", snippet: 'allDayLabel: "text-3xs sm:text-xs"' },
  { file: "components/calendar/week-view.tsx", snippet: 'hourLabel: "text-3xs sm:text-xs"' },
  { file: "app/meals/meal-sheet.tsx", snippet: 'className="min-h-11 px-1 text-xs sm:text-sm whitespace-normal leading-tight"' },
  { file: "plugins/energy/components/energy-now-line.tsx", snippet: 'size === "page" ? "text-lg font-medium leading-relaxed sm:text-xl"' },
  { file: "app/recipes/[id]/page.tsx", snippet: "md:text-xl\">{recipe.title}" },
  { file: "app/recipes/[id]/page.tsx", snippet: 'id="cook-ingredients"' },
  { file: "app/recipes/[id]/page.tsx", snippet: 'id="cook-steps"' },
  { file: "app/recipes/[id]/page.tsx", snippet: "text-left text-lg transition-opacity md:text-xl" },
  { file: "app/recipes/[id]/page.tsx", snippet: "text-xl leading-relaxed md:text-2xl" },
];

function files(): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    if (statSync(p).isDirectory()) {
      for (const e of readdirSync(p)) walk(join(p, e));
    } else if (p.endsWith(".tsx")) {
      out.push(p);
    }
  };
  for (const s of SCOPE) {
    const p = join(SRC, s);
    expect(existsSync(p), `scope entry ${s} is gone: update SCOPE`).toBe(true);
    walk(p);
  }
  return out;
}

type Hit = { file: string; line: number; text: string };

const SIZE = String.raw`text-(?:xs|sm|base|lg|[2-9]?xl|2xs|3xs|\[[^\]]+\])`;

/** The checks, over one file's source. Exported shape for the self-test below. */
function check(file: string, source: string) {
  const lines = source.split("\n");
  const steps: Hit[] = [];
  const headings: Hit[] = [];
  const large: Hit[] = [];
  const at = (index: number) => source.slice(0, index).split("\n").length;

  // 1. A type step for one kind of screen.
  const stepRes = [
    new RegExp(String.raw`wall-portrait:(?:${SIZE}|leading-|tracking-|font-(?:light|normal|medium|semibold|bold))`, "g"),
    new RegExp(String.raw`\[html\[data-kiosk\]_&\]:${SIZE}`, "g"),
    new RegExp(String.raw`orientation:portrait\)\]:${SIZE}`, "g"),
    new RegExp(String.raw`\[&_label\]:text-(?:lg|[2-9]?xl)`, "g"),
    new RegExp(String.raw`\b(?:sm|md|lg|xl):${SIZE}`, "g"),
  ];
  for (const re of stepRes) {
    for (const m of source.matchAll(re)) {
      const line = at(m.index!);
      const text = lines[line - 1].trim();
      if (ALLOWED_STEP.some((a) => a.file === file && text.includes(a.snippet))) continue;
      steps.push({ file, line, text });
    }
  }
  // A ternary on the wall (or a "large" row) that picks a different size.
  const ternary = /\b(?:wall|isWall|large)\s*\?\s*("[^"]*"|`[^`]*`)\s*:\s*("[^"]*"|`[^`]*`)/g;
  for (const m of source.matchAll(ternary)) {
    if (new RegExp(`\\b${SIZE}`).test(m[1]) || new RegExp(`\\b${SIZE}`).test(m[2])) {
      const line = at(m.index!);
      steps.push({ file, line, text: lines[line - 1].trim() });
    }
  }

  // 2. Headings size themselves from TYPE.
  for (const m of source.matchAll(/<h[23]\b[^>]*?className=(\{`[^`]*`\}|\{[^}]*\}|"[^"]*")/g)) {
    const cls = m[1];
    if (/\bsr-only\b/.test(cls)) continue;
    if (new RegExp(`\\b${SIZE}`).test(cls) || cls.includes("text-kiosk-label")) {
      const line = at(m.index!);
      const text = lines[line - 1].trim();
      if (ALLOWED_LARGE.some((a) => a.file === file && text.includes(a.snippet))) continue;
      headings.push({ file, line, text });
    }
  }

  // 3. Nothing above text-lg but the listed exceptions.
  for (const m of source.matchAll(/\btext-(?:[2-9]?xl)\b/g)) {
    const line = at(m.index!);
    const text = lines[line - 1].trim();
    if (ALLOWED_LARGE.some((a) => a.file === file && text.includes(a.snippet))) continue;
    large.push({ file, line, text });
  }
  return { steps, headings, large };
}

function scan() {
  const all = { steps: [] as Hit[], headings: [] as Hit[], large: [] as Hit[] };
  for (const path of files()) {
    const rel = relative(SRC, path);
    const r = check(rel, readFileSync(path, "utf8"));
    all.steps.push(...r.steps);
    all.headings.push(...r.headings);
    all.large.push(...r.large);
  }
  return all;
}

const show = (hits: Hit[]) => hits.map((h) => `${h.file}:${h.line}  ${h.text}`).join("\n");

test.describe("type scale on the redesigned pages", () => {
  test("the scale is the Home Assistant surfaces' sizes", () => {
    // If one of these moves, it moves on every page at once: that is a design
    // decision for the owner, not a side effect.
    expect(TYPE.pageTitle).toBe("font-display text-2xl font-light");
    expect(TYPE.section).toBe("font-display text-lg font-medium");
    expect(TYPE.rowTitle).toBe("text-base font-medium");
    expect(TYPE.meta).toBe("text-sm text-muted-foreground");
    expect(TYPE.chip).toBe("text-xs font-semibold");
  });

  test("no page steps its type up for the wall, a kiosk, a portrait screen or a breakpoint", () => {
    const { steps } = scan();
    expect(steps, `type steps for one kind of screen:\n${show(steps)}`).toEqual([]);
  });

  test("every section heading takes its size from TYPE", () => {
    const { headings } = scan();
    expect(headings, `headings with their own size:\n${show(headings)}`).toEqual([]);
  });

  test("nothing is larger than a section heading except the listed figures", () => {
    const { large } = scan();
    expect(large, `sizes above the scale:\n${show(large)}`).toEqual([]);
  });

  test("the checks catch what they are for", () => {
    // Each of these is a way the pages used to differ; the check must see it.
    const bad = [
      `<h2 className="text-kiosk-label">Heute</h2>`,
      `<h2 className="font-display text-xl font-semibold">Zutaten</h2>`,
      `<h3 className={\`font-semibold text-sm \${today}\`}>Mo</h3>`,
      `<span className={cn("block", wall ? "text-2xl" : "text-base")}>Mathe</span>`,
      `<p className="font-medium wall-portrait:text-2xl">x</p>`,
      `<span className="font-medium [@media(min-width:1000px)_and_(orientation:portrait)]:text-xl">Milch</span>`,
      `<h2 className="font-semibold md:text-lg">Rezept</h2>`,
      `<p className="text-3xl">Titel</p>`,
    ];
    for (const src of bad) {
      const r = check("app/example/page.tsx", src);
      expect(r.steps.length + r.headings.length + r.large.length, src).toBeGreaterThan(0);
    }
    const good = [
      `<h2 className={TYPE.section}>Heute</h2>`,
      `<h2 className={\`px-1 \${TYPE.section}\`}>Heute</h2>`,
      `<h2 className="sr-only">Status</h2>`,
      `<div className={wall ? "grid-cols-2" : "grid-cols-1"} />`,
    ];
    for (const src of good) {
      const r = check("app/example/page.tsx", src);
      expect([...r.steps, ...r.headings, ...r.large], src).toEqual([]);
    }
  });
});
