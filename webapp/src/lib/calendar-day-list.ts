import { lastCoveredInstant } from "@/lib/calendar-event";

/**
 * When an event happens on one day of the day list (components/calendar/
 * day-list.tsx): all day — its own, or a trip that runs through the whole day
 * (`continues`) — from its start on the day it begins, until its end on the
 * day it ends, or start to end within the day.
 */
export type DayListWhen =
  | { kind: "allDay"; continues: boolean }
  | { kind: "from"; start: Date; lastDay: Date }
  | { kind: "until"; end: Date }
  | { kind: "range"; start: Date; end: Date };

export interface DayListEntry<T> {
  event: T;
  when: DayListWhen;
}

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/**
 * The events on `day` (local days, an end exclusive as in lib/calendar-event.ts),
 * all-day ones first, then by start.
 */
export function dayListEntries<T extends { start: Date; end: Date; allDay: boolean }>(
  events: readonly T[],
  day: Date,
): DayListEntry<T>[] {
  const d = dayStart(day);
  const entries: DayListEntry<T>[] = [];
  for (const event of events) {
    const first = dayStart(event.start);
    const last = dayStart(lastCoveredInstant(event));
    if (d < first || d > last) continue;
    let when: DayListWhen;
    if (event.allDay) when = { kind: "allDay", continues: false };
    else if (first < d && last > d) when = { kind: "allDay", continues: true };
    else if (first < d) when = { kind: "until", end: event.end };
    else if (last > d) when = { kind: "from", start: event.start, lastDay: new Date(last) };
    else when = { kind: "range", start: event.start, end: event.end };
    entries.push({ event, when });
  }
  // Its own all-day events, then timed ones running through the day, then the rest.
  const allDay = (e: DayListEntry<T>) => (e.when.kind !== "allDay" ? 2 : e.when.continues ? 1 : 0);
  // "until" sorts by its day's midnight, before the day's own events.
  const startOn = (e: DayListEntry<T>) => Math.max(e.event.start.getTime(), d);
  return entries.sort((a, b) => allDay(a) - allDay(b) || startOn(a) - startOn(b));
}
