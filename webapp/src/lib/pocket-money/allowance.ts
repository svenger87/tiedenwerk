/**
 * When the allowance is paid, and when it lands next.
 *
 * This exists because "the biweekly drop isn't happening" was reported
 * as a bug when the cron was in fact paying perfectly on schedule — the
 * app simply never showed when the next one was due, so ten quiet days
 * were indistinguishable from a broken job.
 *
 * The prediction must match `/api/cron/process-allowance` exactly, or it
 * replaces one confusion with a worse one — so both read the same rule
 * below: the cron asks allowanceDue about today, the screens and the
 * forecast ask nextAllowanceDay.
 *
 * Everything here is a calendar day (`YYYY-MM-DD`) on the family's clock,
 * never a moment. A pay day is a chosen weekday, every 7, 14 or 28 days, or
 * a day of the month (the month's last day when it is shorter). The next one
 * is counted from the pay day the last payment was FOR
 * (`last_allowance_due`), not from when it was made: a late payment moves
 * nothing, and a changed time zone repeats nothing. It is the first pay day
 * that is far enough from the last:
 *
 *   - paid last for a day of this same schedule: at least (interval - 1)
 *     days, which an interval that isn't a multiple of 7 rounds up to the
 *     weekday;
 *   - paid last for another day (a parent moved the pay day): more than half
 *     the interval — 4 days for weekly, 8 for fortnightly, 15 for every four
 *     weeks, 16 for monthly. Moving the day must neither pay a second time
 *     within days nor make a child wait a whole extra interval. A new day
 *     that comes sooner than that waits for its next occurrence;
 *   - and never before `allowance_since`, the day the schedule was last
 *     changed, switched on, or the child restored from the recycle bin
 *     (docker/migrations/134_allowance_pay_days.sql): days before that were
 *     not missed.
 *
 * A pay day that passed unpaid (the server was off) is paid on the next run.
 * When several did, one payment is made, for the latest of them.
 */

import { addDays } from "@/lib/local-date";

export interface AllowanceSchedule {
  /** The pay day the last payment was for; null for an account never paid. */
  lastDue: string | null;
  /** Pay days before this one do not count as missed; null: before today. */
  since: string | null;
  /** Cadence in days: 7 weekly, 14 fortnightly, 28 every four weeks. Not used with a monthDay. */
  intervalDays: number;
  /** 0 = Sunday, matching getUTCDay. Not used with a monthDay. */
  dayOfWeek: number;
  /** Paid monthly on this day, 1 to 31; null for the weekday cadence. */
  monthDay: number | null;
}

/** An account's schedule columns, as the table has them. */
export interface AllowanceColumns {
  allowance_day_of_week: number;
  allowance_interval_days?: number | null;
  allowance_month_day?: number | null;
  allowance_since?: string | null;
  last_allowance_due?: string | null;
  last_allowance_at?: string | null;
}

/**
 * A stored date or moment as its calendar day (UTC), or null when it names
 * none this app could have written: a restored backup can hold any date
 * PostgreSQL knows, `infinity` and the year 9999 among them, and the sums
 * below need a real day. Unreadable counts as not there.
 */
function storedDay(value: string | null | undefined): string | null {
  if (!value || !/^(19|2\d)\d\d-\d\d-\d\d/.test(value)) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString().slice(0, 10);
}

export function allowanceSchedule(account: AllowanceColumns): AllowanceSchedule {
  return {
    // Without a stored pay day: the day it was paid, which was the pay day by UTC.
    lastDue: storedDay(account.last_allowance_due) ?? storedDay(account.last_allowance_at),
    since: storedDay(account.allowance_since),
    intervalDays: account.allowance_interval_days ?? 7,
    dayOfWeek: account.allowance_day_of_week,
    monthDay: account.allowance_month_day ?? null,
  };
}

/** Monthly, for the moved-day wait. */
const MONTH_DAYS = 30;

/**
 * Calendar days since the last payment a moved pay day waits for: more
 * than half the interval (weekly 4, fortnightly 8, 28 days 15, 30 days 16).
 */
export function movedDayWaitDays(intervalDays: number): number {
  return Math.floor(Math.max(1, Math.floor(intervalDays)) / 2) + 1;
}

const weekdayOf = (day: string): number => new Date(`${day}T12:00:00Z`).getUTCDay();

/** `monthDay` in `day`'s month moved by `months`, or that month's last day when it is shorter. */
function dayInMonth(day: string, months: number, monthDay: number): string {
  const [y, m] = day.split("-").map(Number);
  const length = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(monthDay, length))).toISOString().slice(0, 10);
}

/** The schedule's first day on or after `from`. */
function payDayFrom(s: AllowanceSchedule, from: string): string {
  if (s.monthDay !== null) {
    const day = dayInMonth(from, 0, s.monthDay);
    return day >= from ? day : dayInMonth(from, 1, s.monthDay);
  }
  return addDays(from, (s.dayOfWeek - weekdayOf(from) + 7) % 7);
}

/** The first pay day after one paid for `last`. */
function payDayAfter(s: AllowanceSchedule, last: string): string {
  // Monthly dates lie 28 days or more apart, so the moved-day wait never
  // skips one of the schedule's own.
  if (s.monthDay !== null) return payDayFrom(s, addDays(last, movedDayWaitDays(MONTH_DAYS)));
  const interval = Math.max(1, Math.floor(s.intervalDays));
  const wait = weekdayOf(last) === s.dayOfWeek ? Math.max(1, interval - 1) : movedDayWaitDays(interval);
  return payDayFrom(s, addDays(last, wait));
}

function validSchedule(s: AllowanceSchedule): boolean {
  if (s.monthDay !== null) return Number.isInteger(s.monthDay) && s.monthDay >= 1 && s.monthDay <= 31;
  return Number.isInteger(s.dayOfWeek) && s.dayOfWeek >= 0 && s.dayOfWeek <= 6 && Number.isFinite(s.intervalDays);
}

/** The first pay day still open, which may have passed. */
function openPayDay(s: AllowanceSchedule, today: string): string {
  const since = s.since ?? today;
  if (!s.lastDue) return payDayFrom(s, since);
  const next = payDayAfter(s, s.lastDue);
  return next >= since ? next : payDayFrom(s, since);
}

/**
 * The pay day to pay for on `today`, or null when none is open: today's, or
 * the latest one missed. Earlier missed ones are let go.
 */
export function allowanceDue(s: AllowanceSchedule, today: string): string | null {
  if (!validSchedule(s)) return null;
  let due = openPayDay(s, today);
  if (due > today) return null;
  for (let next = payDayAfter(s, due); next <= today; next = payDayAfter(s, next)) due = next;
  return due;
}

/**
 * The day the next payment is made, `YYYY-MM-DD`, or null for a schedule that
 * names no day. Never the past: a missed pay day is paid on the next run, so
 * today.
 */
export function nextAllowanceDay(s: AllowanceSchedule, today: string): string | null {
  if (!validSchedule(s)) return null;
  const next = openPayDay(s, today);
  return next > today ? next : today;
}

/** Whole days from `today` until `day`. 0 means today. */
export function daysUntil(day: string, today: string): number {
  return Math.max(0, Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000));
}

/** A pay day as a screen writes it: "Sat, 26 Dec". A calendar day, so no zone may move it. */
export function formatPayDay(day: string, locale: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(locale, {
    weekday: "short", day: "numeric", month: "short", timeZone: "UTC",
  });
}
