import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ALARM_STATE_KEYS, binarySensorStateKey } from "../src/lib/ha-entity-display";

/**
 * The room screen's tiles and the detail sheet describe one entity in the
 * same words (discussion #846). A door sensor's sheet said "Closed" while its
 * tile, one tap behind it, said "Off"; an alarm panel's tile printed the raw
 * `disarmed`. And a binary sensor's 24-hour history was drawn as a smooth
 * curve, a door seemingly easing open and shut all day, where it is a series
 * of states.
 */

const SRC = join(__dirname, "..", "src");
const read = (...parts: string[]) => readFileSync(join(SRC, ...parts), "utf8");
const page = read("app", "home-automation", "page.tsx");
const sheet = read("components", "home-assistant", "entity-detail-sheet.tsx");
const chart = read("components", "home-assistant", "mini-chart.tsx");
const messages = (locale: string) =>
  JSON.parse(readFileSync(join(__dirname, "..", "messages", `${locale}.json`), "utf8")).homeAutomation;

test("a door tile reads Open or Closed from its device class, as the sheet does", () => {
  expect(page).toContain('domain === "binary_sensor"');
  expect(page).toContain("binarySensorStateKey(");
  expect(page).toContain('useTranslations("homeAutomation.binarySensorState")');
  // The sheet uses the same helper and the same words.
  expect(sheet).toContain("binarySensorStateKey(deviceClass, entity.state)");
  expect(binarySensorStateKey("door", "off")).toBe("doorClosed");
  expect(binarySensorStateKey("door", "on")).toBe("doorOpen");
  expect(binarySensorStateKey("window", "off")).toBe("doorClosed");
  // A class without words of its own keeps plain on/off.
  expect(binarySensorStateKey(undefined, "on")).not.toBe("doorOpen");
});

test("an alarm panel's tile and sheet share one list of states, each with words in every language", () => {
  expect(page).toContain('domain === "alarm_control_panel" && ALARM_STATE_KEYS.includes(state)');
  expect(sheet).toContain("ALARM_STATE_KEYS.includes(entity.state)");
  // One list, in the library, not a copy in each file.
  expect(sheet).not.toMatch(/const ALARM_STATE_KEYS/);
  expect(page).not.toMatch(/const ALARM_STATE_KEYS/);
  for (const locale of ["en", "de", "fr", "zh"]) {
    const alarm = messages(locale).alarmState;
    for (const key of ALARM_STATE_KEYS) expect(alarm?.[key], `${locale}.alarmState.${key}`).toBeTruthy();
    const binary = messages(locale).binarySensorState;
    for (const key of ["doorOpen", "doorClosed"]) expect(binary?.[key], `${locale}.binarySensorState.${key}`).toBeTruthy();
  }
});

test("a binary history is drawn as steps, a numeric one as a curve", () => {
  expect(sheet).toContain('stepped={historyKind === "band"}');
  const miniChart = chart.slice(chart.indexOf("export function MiniChart("), chart.indexOf("export function Sparkline("));
  expect(miniChart).toContain('type={stepped ? "stepAfter" : "monotone"}');
  expect(miniChart).not.toContain('type="monotone"');
});
