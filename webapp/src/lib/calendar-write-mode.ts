export interface WritableCalendar {
  id: string;
  google_calendar_id: string | null;
  ics_url: string | null;
  caldav_url: string | null;
  caldav_server_url: string | null;
  caldav_read_only: boolean | null;
}

/** Where a new event in this calendar goes; subscriptions take nothing. */
export function calendarWriteMode(calendar: WritableCalendar): "local" | "google" | "caldav" | "read_only" {
  if (calendar.ics_url || calendar.caldav_read_only) return "read_only";
  if (calendar.caldav_url) return "caldav";
  if (calendar.google_calendar_id) return "google";
  return "local";
}

/** Whether the calendar's events can only be read here: a subscription, a read-only CalDAV calendar. */
export function isReadOnlyCalendar(calendar: WritableCalendar): boolean {
  return calendarWriteMode(calendar) === "read_only";
}

/**
 * Whether the add form offers the calendar. Not a subscription, whose next
 * sync would overwrite what was added, and not the waste or holiday calendars,
 * which their own sources fill.
 */
export function takesNewEvents(
  calendar: WritableCalendar & { is_holidays?: boolean | null; is_waste_collection?: boolean | null },
): boolean {
  return !isReadOnlyCalendar(calendar) && !calendar.is_holidays && !calendar.is_waste_collection;
}
