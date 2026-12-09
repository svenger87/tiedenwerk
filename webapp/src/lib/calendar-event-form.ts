import { lastCoveredInstant } from "@/lib/calendar-event";
import { toLocalDateKey } from "@/lib/local-date";

/**
 * The times in the calendar's add and edit form, in the family's wall time.
 *
 * A start and an end, each a day and (for a timed event) a time of day, so an
 * event over several days or past midnight can be entered and stays what it
 * is when saved. The days are read for their date only; the times are what an
 * `<input type="time">` holds, "HH:mm" on the 24-hour clock whatever the
 * family's clock shows, because that input takes nothing else.
 */
export interface EventFormTimes {
  allDay: boolean;
  startDate: Date;
  endDate: Date;
  startTime: string;
  endTime: string;
}

export type EventFormProblem = "badTime" | "endBeforeStart";

const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const pad = (n: number) => String(n).padStart(2, "0");
const MINUTE = 60_000;

/** "HH:mm" for a time input, never the display form ("8:30 AM"). */
export function timeInputValue(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Hours and minutes of a time input's value; null for anything it could not have produced. */
function parseTime(value: string): { h: number; m: number } | null {
  const match = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(value);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  return h < 24 && m < 60 ? { h, m } : null;
}

const atTime = (day: Date, t: { h: number; m: number }) =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate(), t.h, t.m, 0, 0);

/** A new event's form: on `day`, 09:00 to 10:00. */
export function newEventForm(day: Date): EventFormTimes {
  return { allDay: false, startDate: dayOf(day), endDate: dayOf(day), startTime: "09:00", endTime: "10:00" };
}

/** The form for an event as the calendar draws it (lib/calendar-event.ts). */
export function eventFormFromEvent(event: { start: Date; end: Date; allDay: boolean }): EventFormTimes {
  if (event.allDay) {
    return {
      allDay: true,
      startDate: dayOf(event.start),
      // The last day it covers: an all-day end is the evening of that day, or
      // the next midnight on an old imported row.
      endDate: dayOf(lastCoveredInstant(event)),
      startTime: "09:00",
      endTime: "10:00",
    };
  }
  return {
    allDay: false,
    startDate: dayOf(event.start),
    endDate: dayOf(event.end),
    startTime: timeInputValue(event.start),
    endTime: timeInputValue(event.end),
  };
}

/**
 * The event's first and last moment in wall time, on the minute; null when a
 * time cannot be read. All day: the first day's midnight to the last day's
 * 23:59:59.999, as every writer of all-day rows stores it.
 */
export function formWallRange(form: EventFormTimes): { start: Date; end: Date } | null {
  if (form.allDay) {
    const start = dayOf(form.startDate);
    const last = dayOf(form.endDate);
    return { start, end: new Date(last.getFullYear(), last.getMonth(), last.getDate(), 23, 59, 59, 999) };
  }
  const startTime = parseTime(form.startTime);
  const endTime = parseTime(form.endTime);
  if (!startTime || !endTime) return null;
  return { start: atTime(form.startDate, startTime), end: atTime(form.endDate, endTime) };
}

/** What stops the form from saving, or null. */
export function checkEventForm(form: EventFormTimes): EventFormProblem | null {
  const range = formWallRange(form);
  if (!range) return "badTime";
  if (range.end < range.start) return "endBeforeStart";
  return null;
}

/**
 * The event's columns for a save: the instants (`fromWall` turns the family's
 * wall time into one, useFamilyTime) and, all day, the picked days (#733).
 * The same object goes to the database and, from useUpdateEvent, to Google;
 * CalDAV re-reads the row it lands in. Call checkEventForm first.
 */
export function eventTimesForSave(
  form: EventFormTimes,
  fromWall: (wall: Date) => Date,
): { start_at: string; end_at: string; all_day: boolean; starts_on: string | null; ends_on: string | null } {
  const range = formWallRange(form);
  if (!range) throw new Error("eventTimesForSave: a time could not be read; checkEventForm first");
  return {
    start_at: fromWall(range.start).toISOString(),
    end_at: fromWall(range.end).toISOString(),
    all_day: form.allDay,
    starts_on: form.allDay ? toLocalDateKey(form.startDate) : null,
    ends_on: form.allDay ? toLocalDateKey(form.endDate) : null,
  };
}

/**
 * A new start, with the end moved along so the event keeps its length — a
 * trip moved by a week stays three days, an hour from 23:30 ends at 00:30 the
 * next day. When the current times cannot be read, only the start changes.
 */
export function withStart(form: EventFormTimes, change: { date?: Date; time?: string }): EventFormTimes {
  const next: EventFormTimes = {
    ...form,
    startDate: change.date ? dayOf(change.date) : form.startDate,
    startTime: change.time ?? form.startTime,
  };
  if (form.allDay) {
    const days = Math.round((dayOf(form.endDate).getTime() - dayOf(form.startDate).getTime()) / 86_400_000);
    const end = dayOf(next.startDate);
    end.setDate(end.getDate() + Math.max(0, days));
    return { ...next, endDate: end };
  }
  const before = formWallRange(form);
  const startTime = parseTime(next.startTime);
  if (!before || !startTime) return next;
  const length = Math.max(0, before.end.getTime() - before.start.getTime());
  const start = atTime(next.startDate, startTime);
  // By minutes, so a change of clocks in between moves the wall time with it.
  const end = new Date(start);
  end.setMinutes(end.getMinutes() + Math.round(length / MINUTE));
  return { ...next, endDate: dayOf(end), endTime: timeInputValue(end) };
}
