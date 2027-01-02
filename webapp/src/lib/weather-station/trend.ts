/** What the small history adds to a reading: the pressure trend, and today's measured range. Pure. */

import type { PressureTrend } from "./types";

export interface HistoryRow {
  /** Epoch ms. */
  at: number;
  pressureHpa: number | null;
  temperatureC: number | null;
}

const HOUR = 60 * 60_000;
export const TREND_MS = 3 * HOUR;
/** How far from three hours ago the older value may be. */
export const TREND_SLACK_MS = HOUR / 2;
/** Less than this in three hours is steady. */
export const TREND_STEADY_HPA = 1;
/** Longer than this without a measurement, and the coldest hour may be missing. */
export const DAY_GAP_MS = 2 * HOUR;

/** How much the pressure changed in about three hours, hPa; null without a value from then. */
export function pressureChange(pressureHpa: number, at: number, history: readonly HistoryRow[]): number | null {
  const wanted = at - TREND_MS;
  let best: HistoryRow | null = null;
  for (const row of history) {
    if (row.pressureHpa === null || Math.abs(row.at - wanted) > TREND_SLACK_MS) continue;
    if (!best || Math.abs(row.at - wanted) < Math.abs(best.at - wanted)) best = row;
  }
  return best ? pressureHpa - best.pressureHpa! : null;
}

export function trendOf(changeHpa: number): PressureTrend {
  // As it is shown, with one decimal: 1012.3 after 1011.3 is 1, whatever the floating point says.
  const change = Math.round(changeHpa * 10) / 10;
  if (change >= TREND_STEADY_HPA) return "rising";
  return change <= -TREND_STEADY_HPA ? "falling" : "steady";
}

/**
 * The lowest and highest temperature measured since `dayStart`, the one now
 * included. Null when more than DAY_GAP_MS of the day went unmeasured: the
 * station is asked only while a screen shows the weather, and "today from 9°"
 * is wrong when nobody looked at night.
 */
export function measuredToday(
  temperatureC: number, at: number, dayStart: number, history: readonly HistoryRow[],
): { lowC: number; highC: number } | null {
  const rows = history
    .filter((r) => r.temperatureC !== null && r.at >= dayStart && r.at <= at)
    .sort((a, b) => a.at - b.at);
  let before = dayStart;
  let [lowC, highC] = [temperatureC, temperatureC];
  for (const row of [...rows, { at, temperatureC }]) {
    if (row.at - before > DAY_GAP_MS) return null;
    before = row.at;
    lowC = Math.min(lowC, row.temperatureC!);
    highC = Math.max(highC, row.temperatureC!);
  }
  return { lowC, highC };
}
