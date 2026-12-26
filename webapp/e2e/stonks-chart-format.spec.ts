import { test, expect } from "@playwright/test";
import { chartFormatters, isIntraday } from "@/lib/stonks/chart-format";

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

test("candles a day apart are not intraday, not even across the clock change", () => {
  const every = (step: number) => [0, 1, 2].map((i) => ({ time: i * step }));
  expect(isIntraday(every(300))).toBe(true);
  expect(isIntraday(every(3600))).toBe(true);
  expect(isIntraday(every(86_400))).toBe(false);
  expect(isIntraday([{ time: 0 }, { time: 23 * 3600 }])).toBe(false);
  expect(isIntraday([])).toBe(false);
});
