import { expect, test } from "@playwright/test";
import { MAX_STEP_SECONDS, stepTimerLabel, stepTimes } from "../src/lib/recipe-step-times";
import { MAX_TIMER_LABEL, MAX_TIMER_SECONDS } from "../src/lib/timers";

/** Which times cooking mode finds in a step, to offer a timer for each. */
const MIN = 60;
const H = 3600;

const FOUND: [string, number[]][] = [
  ["Die Nudeln 8 Minuten kochen.", [8 * MIN]],
  ["Zugedeckt 20–25 Min. köcheln lassen", [20 * MIN]],
  ["ca. 20 bis 25 Minuten backen", [20 * MIN]],
  ["1 1/2 Stunden schmoren", [1.5 * H]],
  ["1½ Std. ruhen lassen", [1.5 * H]],
  ["1,5 Stunden bei 180 °C", [1.5 * H]],
  ["½ Stunde ziehen lassen", [H / 2]],
  ["1 Stunde und 20 Minuten im Ofen", [80 * MIN]],
  ["1 Stunde ruhen und 20 Minuten backen", [H, 20 * MIN]],
  ["Eine halbe Stunde kühl stellen, dann eine Stunde gehen lassen", [H / 2, H]],
  ["Dreiviertelstunde backen, eine Viertelstunde ruhen", [45 * MIN, 15 * MIN]],
  ["30 Sekunden mixen, nach 1 Min. 30 Sek. wenden", [30, 90]],
  ["Je Seite 3 Minuten braten, dann nochmal 3 Minuten", [3 * MIN]],
  ["Bake for 10-12 minutes, then rest 5 mins", [10 * MIN, 5 * MIN]],
  ["Simmer 1 hour and 15 minutes; after half an hour, stir", [75 * MIN, H / 2]],
  ["Let the 10-minute dough rest", [10 * MIN]],
  ["Cuire 1 h 30 à 180 °C, puis 10 à 15 minutes", [90 * MIN, 10 * MIN]],
  ["Cuire 1h30.", [90 * MIN]],
  ["Laisser reposer une demi-heure", [H / 2]],
  ["煮10分钟，再焖1小时30分", [10 * MIN, 90 * MIN]],
  ["冷藏半小时", [H / 2]],
];
for (const [text, seconds] of FOUND) test(`"${text}"`, () => expect(stepTimes(text)).toEqual(seconds));

const NOT_A_TIME = [
  "Bei 180 °C Umluft backen",
  "2 Minutensteaks anbraten",
  "4 Eier und 200 g Mehl mischen",
  "3 Handvoll Spinat, 1/2 TL Salz",
  "Um 18 Uhr servieren",
  "0 Minuten",
  "99 Stunden",
  "",
];
for (const text of NOT_A_TIME) test(`no time in "${text}"`, () => expect(stepTimes(text)).toEqual([]));

test("not more buttons than a step can carry, and quick on any text", () => {
  expect(stepTimes("1 min 2 min, 3 min, 4 min, 5 min, 6 min")).toHaveLength(4);
  const started = Date.now();
  stepTimes(`1${" ".repeat(50_000)}x ${"1-".repeat(20_000)} ${"9".repeat(20_000)}`);
  expect(Date.now() - started).toBeLessThan(2_000);
});

test("the limits are the timers' own", () => {
  expect(MAX_STEP_SECONDS).toBe(MAX_TIMER_SECONDS);
  expect(stepTimerLabel("Schritt 3", "Lasagne", MAX_TIMER_LABEL)).toBe("Schritt 3 · Lasagne");
  const long = stepTimerLabel("Schritt 3", "Sehr lange Lasagne ".repeat(9), MAX_TIMER_LABEL);
  expect([...long].length).toBeLessThanOrEqual(MAX_TIMER_LABEL);
  expect(long).toMatch(/^Schritt 3 · Sehr lange.*…$/);
});
