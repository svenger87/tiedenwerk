/** Email preferences are per person, unlike push preferences which are per device. */
export const EMAIL_PREFERENCE_COLUMNS = [
  "email_shopping_collaborative",
  "email_todo_collaborative",
  "email_todo_reminders",
  "email_calendar_reminders",
  "email_birthday_reminders",
  "email_meal_prep_reminders",
  "email_reward_requests",
] as const;

export type EmailPreferenceColumn = (typeof EMAIL_PREFERENCE_COLUMNS)[number];

export function emailPreferenceColumn(type: string): EmailPreferenceColumn | null {
  switch (type) {
    case "shopping_collaborative": return "email_shopping_collaborative";
    case "todo_created":
    case "todo_assigned": return "email_todo_collaborative";
    case "todo_reminder": return "email_todo_reminders";
    case "calendar_reminder": return "email_calendar_reminders";
    case "birthday_reminder": return "email_birthday_reminders";
    case "meal_prep_reminder": return "email_meal_prep_reminders";
    case "reward_requested":
    case "reward_decided": return "email_reward_requests";
    default: return null;
  }
}

export function emailRecipientFor(
  person: { email?: string | null; email_notifications_enabled?: boolean | null; [key: string]: unknown },
  notificationType: string,
): string | null {
  const column = emailPreferenceColumn(notificationType);
  if (!person.email_notifications_enabled || !column || person[column] === false) return null;
  const email = person.email?.trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email.toLowerCase();
}

export function smtpPasswordRequired(
  previous: { host?: string; port?: number; username?: string } | null,
  next: { host: string; port: number; username: string },
): boolean {
  if (!previous) return true;
  return previous.host?.trim().toLowerCase() !== next.host.trim().toLowerCase()
    || Number(previous.port) !== Number(next.port)
    || previous.username?.trim() !== next.username.trim();
}
