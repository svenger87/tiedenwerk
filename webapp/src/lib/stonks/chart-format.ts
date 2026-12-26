import type { Timeframe } from "./types";

/** lightweight-charts' TickMarkType, by value: importing the enum would pull the library in here. */
const TICK = { year: 0, month: 1, day: 2 } as const;

/**
 * Whether a range's candles are finer than a day, i.e. whether their time of
 * day says anything; yahoo.ts picks the interval. The candles can't tell:
 * Yahoo ends a daily or weekly series with a live row stamped with the time
 * of the quote, a few hours after the candle before it.
 */
const INTRADAY: Record<Timeframe, boolean> = { "1d": true, "1w": true, "1m": true, "3m": false, "1y": false, max: false };

export const isIntraday = (timeframe: Timeframe): boolean => INTRADAY[timeframe];

/**
 * How the chart writes its times and prices. Left to itself the library
 * prints UTC, one or two hours off for a family in Germany, and a decimal
 * point whatever the screen's language.
 *
 * Intraday times are the family's clock. A candle of a day or more stands
 * for a date, and Yahoo dates it in UTC: read in a zone west of that, a
 * coin's midnight candle would move to the day before.
 *
 * `clockLocale` carries the household's 12- or 24-hour clock (useTimeFormat).
 */
export function chartFormatters(clockLocale: string, timeZone: string | undefined, intraday: boolean) {
  const formatter = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(clockLocale, { timeZone: intraday ? timeZone : "UTC", ...options });
  const year = formatter({ year: "numeric" });
  const month = formatter({ month: "short" });
  const day = formatter({ day: "numeric", month: "short" });
  const clock = formatter({ hour: "2-digit", minute: "2-digit" });
  const full = formatter(
    intraday ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" },
  );
  const price = new Intl.NumberFormat(clockLocale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const at = (time: unknown) => new Date(Number(time) * 1000);

  return {
    /** A label on the time axis; `type` is the library's TickMarkType. */
    tick(time: unknown, type: number): string {
      if (type === TICK.year) return year.format(at(time));
      if (type === TICK.month) return month.format(at(time));
      if (type === TICK.day || !intraday) return day.format(at(time));
      return clock.format(at(time));
    },
    /** The label under the crosshair. */
    time: (time: unknown): string => full.format(at(time)),
    price: (value: number): string => price.format(value),
  };
}
