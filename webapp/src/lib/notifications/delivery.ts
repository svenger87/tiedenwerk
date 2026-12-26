/**
 * Which devices a queued push may reach, per device: its switch for that
 * kind of push, and its quiet hours. Taken out of
 * api/cron/process-notifications unchanged, so the rule can be tested
 * without a cron tick, and so every type -- the reward pushes included --
 * passes through the same one.
 */

import { REWARD_DECIDED, REWARD_PREFERENCE_COLUMN, REWARD_REQUESTED } from "./rewards";

/** The notification_preferences column that switches a type off, or null when none does. */
export function getPreferenceColumn(type: string): string | null {
  switch (type) {
    case "shopping_collaborative":
      return "shopping_collaborative";
    case "todo_created":
    case "todo_assigned":
      return "todo_collaborative";
    case "todo_reminder":
      return "todo_reminders";
    case "calendar_reminder":
      return "calendar_reminders";
    case "birthday_reminder":
      return "birthday_reminders";
    case "meal_prep_reminder":
      return "meal_prep_reminders";
    case REWARD_REQUESTED:
    case REWARD_DECIDED:
      return REWARD_PREFERENCE_COLUMN;
    default:
      return null;
  }
}

export interface DevicePreferences {
  device_id: string | null;
  quiet_hours_enabled?: boolean | null;
  quiet_hours_start?: string | null;
  quiet_hours_end?: string | null;
  [column: string]: unknown;
}

/**
 * Whether `currentTime` ("HH:MM" on the family's clock, clockTime) falls in
 * the device's quiet hours. The start is quiet, the end is not: "until 07:00"
 * lets a push through at 07:00, which is when birthday reminders are sent. A
 * window that crosses midnight (22:00-07:00) is quiet before the end and
 * from the start on.
 *
 * Compared as "HH:MM": the database hands the times back as "22:00:00",
 * and "22:00" sorts before "22:00:00", so the first minute of quiet hours
 * was not quiet.
 */
export function inQuietHours(prefs: DevicePreferences, currentTime: string): boolean {
  if (!prefs.quiet_hours_enabled) return false;
  const start = (prefs.quiet_hours_start || "22:00").slice(0, 5);
  const end = (prefs.quiet_hours_end || "07:00").slice(0, 5);
  const now = currentTime.slice(0, 5);
  if (start > end) return now >= start || now < end;
  return now >= start && now < end;
}

/**
 * "HH:MM" on the wall clock of `timeZone` — the family's (familyTimeZone),
 * which is what a device's quiet hours mean. The server's own clock put a
 * New York family's 23:30 at 05:30, outside 22:00-07:00.
 */
export function clockTime(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("hour")}:${get("minute")}`;
}

/**
 * The subscriptions a push of this type may go to now. A device with no
 * preferences row gets everything, as before; one whose switch for the type
 * is off, or that is in its quiet hours, gets nothing.
 */
export function eligibleSubscriptions<S extends { device_id: string }>(
  subscriptions: readonly S[],
  preferences: readonly DevicePreferences[],
  type: string,
  currentTime: string,
): S[] {
  const column = getPreferenceColumn(type);
  const byDevice = new Map(preferences.map((p) => [p.device_id, p]));
  return subscriptions.filter((sub) => {
    const prefs = byDevice.get(sub.device_id);
    if (!prefs) return true;
    if (column && prefs[column] === false) return false;
    return !inQuietHours(prefs, currentTime);
  });
}

/**
 * The same, from the preferences read as it came back. An unreadable
 * preferences table means nobody, never everybody: sending anyway would
 * ignore every device's quiet hours and switches, and a push that wakes a
 * house at 3 a.m. cannot be unsent. Logged, so a missing push can be traced.
 */
export function eligibleFromRead<S extends { device_id: string }>(
  subscriptions: readonly S[],
  read: { data: unknown; error: unknown },
  type: string,
  currentTime: string,
  log: (message: string, error: unknown) => void = (m, e) => console.error(m, e),
): S[] {
  if (read.error) {
    log(`[notifications] Could not read notification preferences, sending ${type} to nobody:`, read.error);
    return [];
  }
  return eligibleSubscriptions(subscriptions, (read.data ?? []) as DevicePreferences[], type, currentTime);
}

/**
 * How long before an event a device is reminded when it has made no choice:
 * what Settings → Notifications shows for it, and the column's default.
 */
export const DEFAULT_EVENT_REMINDER_MINUTES = 15;

type LeadPreferences = DevicePreferences & {
  calendar_reminders?: boolean | null;
  default_event_reminder_minutes?: number | null;
};

const leadOf = (prefs: LeadPreferences | undefined) =>
  prefs?.default_event_reminder_minutes ?? DEFAULT_EVENT_REMINDER_MINUTES;

/**
 * The different lead times the subscribed devices ask for, shortest first.
 * One reminder is queued per lead time, so a device that chose 5 minutes and
 * one that chose 60 are each told when they asked to be. A device with event
 * reminders off asks for none.
 */
export function eventReminderLeads(
  subscriptions: readonly { device_id: string }[],
  preferences: readonly LeadPreferences[],
): number[] {
  const byDevice = new Map(preferences.map((p) => [p.device_id, p]));
  const leads = new Set<number>();
  for (const { device_id } of subscriptions) {
    const prefs = byDevice.get(device_id);
    if (prefs?.calendar_reminders !== false) leads.add(leadOf(prefs));
  }
  return [...leads].sort((a, b) => a - b);
}

/**
 * The subscriptions that chose the lead time a queued event reminder is for
 * (its `data.reminder_minutes`). A row queued before reminders carried one
 * goes to every device, as it was meant to.
 */
export function subscriptionsForLead<S extends { device_id: string }>(
  subscriptions: readonly S[],
  preferences: readonly LeadPreferences[],
  reminderMinutes: string | undefined,
): S[] {
  if (reminderMinutes === undefined) return [...subscriptions];
  const byDevice = new Map(preferences.map((p) => [p.device_id, p]));
  return subscriptions.filter((sub) => String(leadOf(byDevice.get(sub.device_id))) === reminderMinutes);
}
