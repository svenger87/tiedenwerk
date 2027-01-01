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

/** An address a mail can be sent to as it stands: plain ASCII, nothing that would mean something to the mail server. */
export function isMailAddress(address: string): boolean {
  return /^[\x21-\x7e]+$/.test(address) && /^[^@<>,;:"()[\]\\]+@[^@<>,;:"()[\]\\]+\.[^@<>,;:"()[\]\\]+$/.test(address);
}

/** A row of person_email_settings, as far as it was read. */
export type EmailSettings = { email?: string | null; email_notifications_enabled?: boolean | null }
  & { [column in EmailPreferenceColumn]?: boolean | null };

/** What a person who never chose anything has: no mails, and every kind once they switch them on. */
export const NO_EMAIL_SETTINGS = {
  email: null, email_notifications_enabled: false,
  email_shopping_collaborative: true, email_todo_collaborative: true, email_todo_reminders: true, email_calendar_reminders: true,
  email_birthday_reminders: true, email_meal_prep_reminders: true, email_reward_requests: true,
} satisfies Required<EmailSettings>;

/** The address a mail of this type goes to, or null when the person does not get one. */
export function emailRecipientFor(person: EmailSettings, notificationType: string): string | null {
  const column = emailPreferenceColumn(notificationType);
  if (!person.email_notifications_enabled || !column || person[column] === false) return null;
  const email = person.email?.trim();
  if (!email || !isMailAddress(email)) return null;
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
