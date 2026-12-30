import { test, expect } from "@playwright/test";
import { readFileSync } from "fs";
import { join } from "path";
import {
  icsSyncWindow,
  ICS_WINDOW_PAST_DAYS,
  ICS_WINDOW_FUTURE_DAYS,
} from "../src/lib/ics-fetcher";
import {
  isCalendarSyncRangeDays,
  normalizeCalendarSyncRangeDays,
  DEFAULT_CALENDAR_SYNC_RANGE_DAYS,
  CALENDAR_SYNC_RANGE_DAYS,
} from "../src/lib/calendar-sync-range";

/**
 * Discussion #349: the fixed 60-day-ahead ICS/CalDAV sync window is now a
 * per-family setting (`calendar_sync_range` / SETTINGS_KEYS.calendarSyncRange),
 * one of 60 / 180 / 365 days, default 60. The past side stays fixed at 30 days.
 *
 * What this covers, stack-free:
 *   1. icsSyncWindow produces the right window for each offered value.
 *   2. an invalid or missing stored value normalizes to 60, never an error
 *      and never a wider sync than the default.
 * That every sync reads the family's own value, and that the settings route
 * takes nothing else, is in calendar-sync-settings.spec.ts.
 */

test.describe("the window for each offered value", () => {
  for (const futureDays of CALENDAR_SYNC_RANGE_DAYS) {
    test(`${futureDays} days ahead`, () => {
      const now = new Date("2026-06-15T12:00:00Z");
      const { start, end } = icsSyncWindow(now, futureDays);

      const expectedStart = new Date(now);
      expectedStart.setDate(expectedStart.getDate() - ICS_WINDOW_PAST_DAYS);
      const expectedEnd = new Date(now);
      expectedEnd.setDate(expectedEnd.getDate() + futureDays);

      expect(start.toISOString()).toBe(expectedStart.toISOString());
      expect(end.toISOString()).toBe(expectedEnd.toISOString());

      // Past side never moves with the setting.
      const daysOfHistory = Math.round((now.getTime() - start.getTime()) / 86_400_000);
      expect(daysOfHistory).toBe(ICS_WINDOW_PAST_DAYS);
    });
  }

  test("no argument keeps the old default — existing callers are unaffected", () => {
    const now = new Date("2026-06-15T12:00:00Z");
    const withDefault = icsSyncWindow(now);
    const withExplicit60 = icsSyncWindow(now, 60);
    expect(withDefault.start.toISOString()).toBe(withExplicit60.start.toISOString());
    expect(withDefault.end.toISOString()).toBe(withExplicit60.end.toISOString());
    expect(ICS_WINDOW_FUTURE_DAYS).toBe(60);
  });
});

test.describe("an invalid value falls back to 60", () => {
  const invalid: unknown[] = [undefined, null, 0, 61, 90, 400, -60, "60", "365", {}, [], NaN];

  invalid.forEach((value, i) => {
    test(`[${i}] ${String(value)} is not a valid range`, () => {
      expect(isCalendarSyncRangeDays(value)).toBe(false);
      expect(normalizeCalendarSyncRangeDays(value)).toBe(60);
    });
  });

  test("the three offered values are, and only they are, valid", () => {
    expect(CALENDAR_SYNC_RANGE_DAYS).toEqual([60, 180, 365]);
    for (const value of CALENDAR_SYNC_RANGE_DAYS) {
      expect(isCalendarSyncRangeDays(value)).toBe(true);
      expect(normalizeCalendarSyncRangeDays(value)).toBe(value);
    }
  });

  test("the default is 60, unchanged behaviour for a family that never picks", () => {
    expect(DEFAULT_CALENDAR_SYNC_RANGE_DAYS).toBe(60);
  });
});

// The settings card is a client component: the module it imports must not
// reach next/headers through the server database client, or the production
// build fails ("You're importing a module that depends on next/headers").
test("the client-side half imports nothing server-only", () => {
  const src = readFileSync(join(__dirname, "../src/lib/calendar-sync-range.ts"), "utf8");
  expect(src).not.toMatch(/lib\/db\/server|next\/headers/);
});
