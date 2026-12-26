import { test, expect } from "@playwright/test";
import { chartFormatters, isIntraday } from "@/lib/stonks/chart-format";
import type { Timeframe } from "@/lib/stonks/types";
import { timeframeToParams } from "@/lib/stonks/yahoo";

/**
 * The stock chart's times. The library prints UTC unless told otherwise, so
 * the US opening bell stood at 14:30 on a German wall instead of 15:30 (#915).
 */
const TIME = 3; // the library's TickMarkType.Time
const DAY = 2;
const seconds = (iso: string) => Date.parse(iso) / 1000;
const plain = (s: string) => s.replace(/\s/g, " ");

test("intraday times are the family's clock, in winter and in summer", () => {
  const berlin = chartFormatters("de-DE-u-hc-h23", "Europe/Berlin", true);
  expect(berlin.tick(seconds("2026-12-21T14:30:00Z"), TIME)).toBe("15:30");
  expect(berlin.tick(seconds("2026-07-20T13:30:00Z"), TIME)).toBe("15:30");
  expect(berlin.time(seconds("2026-12-21T14:30:00Z"))).toBe("21.12.2026, 15:30");
});

test("the household's 12- or 24-hour clock holds in the chart too", () => {
  const at = seconds("2026-12-21T14:30:00Z");
  expect(plain(chartFormatters("en-US-u-hc-h12", "Europe/Berlin", true).tick(at, TIME))).toBe("03:30 PM");
  expect(chartFormatters("en-US-u-hc-h23", "Europe/Berlin", true).tick(at, TIME)).toBe("15:30");
});

test("a daily candle keeps its date in a zone west of UTC", () => {
  const midnight = seconds("2026-12-21T00:00:00Z");
  const newYork = chartFormatters("en-US-u-hc-h12", "America/New_York", false);
  expect(newYork.tick(midnight, DAY)).toBe("Dec 21");
  expect(newYork.time(midnight)).toBe("Dec 21, 2026");
});

test("prices are written the way the screen's language writes them", () => {
  expect(chartFormatters("de-DE-u-hc-h23", undefined, true).price(346.5)).toBe("346,50");
  expect(chartFormatters("en-US-u-hc-h23", undefined, true).price(1346.5)).toBe("1,346.50");
});

test("a range shows hours exactly when Yahoo is asked for candles finer than a day", () => {
  for (const timeframe of ["1d", "1w", "1m", "3m", "1y", "max"] as const) {
    const { interval } = timeframeToParams(timeframe);
    expect(isIntraday(timeframe), `${timeframe} is fetched in steps of ${interval}`).toBe(/^\d+[mh]$/.test(interval));
  }
});

/**
 * Yahoo ends daily and weekly series with a live row, stamped with the time of
 * the quote. That one short step used to turn the whole chart into an intraday
 * one: hours in every label, and west of UTC the day before.
 */
test("a live row at the end leaves a daily and a weekly chart its dates", () => {
  const labels = (timeframe: Timeframe, times: string[]) => {
    const write = chartFormatters("en-US-u-hc-h23", "America/New_York", isIntraday(timeframe));
    return times.map((iso) => write.time(seconds(iso)));
  };
  // BHP.AX, as Yahoo sent it on 24 December.
  expect(labels("3m", ["2026-12-22T23:00:00Z", "2026-12-23T23:00:00Z", "2026-12-24T03:10:00Z"]))
    .toEqual(["Dec 22, 2026", "Dec 23, 2026", "Dec 24, 2026"]);
  // A weekly series on a Monday: the week's candle, then the quote.
  expect(labels("max", ["2026-12-14T05:00:00Z", "2026-12-21T05:00:00Z", "2026-12-21T17:00:00Z"]))
    .toEqual(["Dec 14, 2026", "Dec 21, 2026", "Dec 21, 2026"]);
});
