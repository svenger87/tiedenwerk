import type { Candle } from "./types";

/** lightweight-charts' TickMarkType, by value: importing the enum would pull the library in here. */
const TICK = { year: 0, month: 1, day: 2 } as const;

const DAY_SECONDS = 24 * 60 * 60;

/** Whether the candles are finer than a day, i.e. whether their time of day says anything. */
export function isIntraday(candles: readonly Pick<Candle, "time">[]): boolean {
  let gap = Infinity;
  for (let i = 1; i < candles.length; i++) gap = Math.min(gap, candles[i].time - candles[i - 1].time);
  // A day is 23 hours long when the clocks change.
  return gap < DAY_SECONDS - 3600;
}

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
