import { randomUUID } from "node:crypto";
import { FAMILY, type Row, type TableDb } from "./table-db";

/** Rows for a family that gets mails, in the in-memory tables of table-db.ts, and the column defaults those do not have. */

export const MIRA = "c1a0de00-7ab1-4000-8000-0000000000b1";
export const PAUL = "c1a0de00-7ab1-4000-8000-0000000000b2";

const DEFAULTS: Record<string, () => Row> = {
  notification_email_deliveries: () => ({
    id: randomUUID(), status: "pending", mail_id: null, attempt_count: 0, last_error: null, sent_at: null,
    next_attempt_at: new Date().toISOString(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  }),
  person_email_settings: () => ({
    email: null, email_notifications_enabled: false, email_shopping_collaborative: true, email_todo_collaborative: true,
    email_todo_reminders: true, email_calendar_reminders: true, email_birthday_reminders: true, email_meal_prep_reminders: true,
    email_reward_requests: true,
  }),
};

export function withDefaults(db: TableDb): void {
  for (const [table, defaults] of Object.entries(DEFAULTS)) {
    const rows = db.rows(table);
    Object.defineProperty(rows, "push", {
      value: (...added: Row[]) => Array.prototype.push.apply(rows, added.map((row) => Object.assign(row, { ...defaults(), ...row }))),
    });
  }
}

export function person(db: TableDb, id: string, name: string, settings: Row | null, more: Row = {}): void {
  const family_id = more.family_id ?? FAMILY;
  db.rows("people").push({ id, family_id, name, is_child: false, deleted_at: null, ...more });
  if (settings) db.rows("person_email_settings").push({ person_id: id, family_id, email_notifications_enabled: true, ...settings });
}

export function mailServerOf(db: TableDb, port: number, family = FAMILY): void {
  db.rows("integration_secrets").push({
    family_id: family, key: "smtp_mail",
    value: { host: "127.0.0.1", port, username: "familie", password: "geheim", fromAddress: "board@example.com", fromName: "Zuhause" },
  });
}
