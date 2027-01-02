import { randomUUID } from "node:crypto";
import type { createAdminClient } from "@/lib/db/server";
import { errorText } from "@/lib/api-error";
import { getFamilyFormat } from "@/lib/family-locale";
import { readFamilyTimeZone } from "@/lib/family-time";
import { outdatedPushes } from "@/lib/notifications/delivery";
import { getPushTranslator, getTranslator } from "@/lib/notifications/messages";
import { buildNotificationPayload, type QueuedNotification } from "@/lib/notifications/payload";
import { REWARD_REQUESTED, batchKey } from "@/lib/notifications/rewards";
import { dropStaleEventReminders } from "@/lib/notifications/stale-events";
import type { Database } from "@/types/database";
import { mailServers } from "./config";
import { emailRecipientFor } from "./preferences";
import { inChunks, isAddressee } from "./queue";
import { SmtpError, sendSmtpEmail, type SmtpConfig } from "./smtp";

type Db = ReturnType<typeof createAdminClient>;
type Deliveries = Database["public"]["Tables"]["notification_email_deliveries"];
type Delivery = Pick<Deliveries["Row"], "id" | "family_id" | "notification_id" | "person_id" | "mail_id" | "attempt_count">;

const JOB = "process-email-notifications";
const MINUTE_MS = 60_000;
const MAX_ATTEMPTS = 5;
const RETRY_MINUTES = [1, 5, 15, 60];
/** Deliveries read at a time. */
const PAGE = 500;
/** No new mail is begun after this; the next run goes on. Well under STALE_MS, so that no run is overtaken. */
const RUN_MS = 4 * MINUTE_MS;
/** A delivery in the hands of a run for this long belongs to one that is gone. */
const STALE_MS = 10 * MINUTE_MS;

/** Typed in one after the other: collected until it has been quiet for a while, but not for ever. */
const COLLECTED = new Set(["shopping_collaborative", "todo_created", "todo_assigned"]);
const QUIET_MS = 5 * MINUTE_MS;
const COLLECT_AT_MOST_MS = 15 * MINUTE_MS;

/** Whether a mail of these notifications may go out now, or more of the same may still come. */
export function collected(notifications: readonly Pick<QueuedNotification, "notification_type" | "scheduled_for">[], now: Date): boolean {
  if (!COLLECTED.has(notifications[0].notification_type)) return true;
  const times = notifications.map((n) => Date.parse(n.scheduled_for));
  return now.getTime() - Math.max(...times) >= QUIET_MS || now.getTime() - Math.min(...times) >= COLLECT_AT_MOST_MS;
}

export interface MailTotals { sent: number; failed: number; skipped: number }

interface Mailing { delivery: Delivery; notification: QueuedNotification }

/**
 * Sends the mails that are due: one for each person and group of
 * notifications (batchKey, as for pushes).
 *
 * A mail is never sent again once the mail server has it. Each delivery is
 * marked `sending` right before it is handed over, and if the "sent"
 * afterwards cannot be written it stays that way: it is closed later, not
 * repeated. A mail that failed before that, or whose answer got lost, is tried
 * again, under the same Message-ID.
 */
export async function sendDueMails(db: Db, now: () => Date = () => new Date()): Promise<MailTotals> {
  const totals: MailTotals = { sent: 0, failed: 0, skipped: 0 };
  const began = Date.now();
  await releaseAbandoned(db, now());

  const mailings = await dueMailings(db, now());
  if (mailings.length === 0) return totals;
  const servers = await mailServers(db, [...new Set(mailings.map((m) => m.delivery.family_id))]);

  const groups = new Map<string, Mailing[]>();
  for (const mailing of mailings) {
    const key = mailing.delivery.mail_id ?? `${mailing.delivery.person_id}|${batchKey(mailing.notification)}`;
    groups.set(key, [...(groups.get(key) ?? []), mailing]);
  }

  /** Families whose mail server just failed: the rest of their mails would only wait for it in turn. */
  const down = new Set<string>();
  for (const group of groups.values()) {
    if (Date.now() - began > RUN_MS) break;
    const { family_id: familyId, mail_id: mailId } = group[0].delivery;
    if (down.has(familyId)) continue;
    if (mailId === null && !collected(group.map((m) => m.notification), now())) continue;
    try {
      const outcome = await sendGroup(db, group, servers.get(familyId) ?? null, now);
      totals.sent += outcome.sent;
      totals.failed += outcome.failed;
      totals.skipped += outcome.skipped;
      if (outcome.serverDown) down.add(familyId);
    } catch (error) {
      // One family's trouble stays its own; its rows are as they were, or released after STALE_MS.
      totals.failed++;
      console.error(`[${JOB}] Family ${familyId}: ${errorText(error)}`);
    }
  }
  return totals;
}

/** What a run that is gone had in hand: back in the queue if nothing was handed over, closed if it may have been. */
async function releaseAbandoned(db: Db, now: Date): Promise<void> {
  const before = new Date(now.getTime() - STALE_MS).toISOString();
  for (const [from, change] of [
    ["claimed", { status: "pending" }],
    ["sending", { status: "failed", last_error: "outcome_unknown" }],
  ] as const) {
    const { error } = await db.from("notification_email_deliveries")
      .update({ ...change, updated_at: now.toISOString() }).eq("status", from).lt("updated_at", before);
    if (error) throw error;
  }
}

/** Everything that waits, not a first part of it: that could cut through a group and make two mails of it. */
async function dueMailings(db: Db, now: Date): Promise<Mailing[]> {
  const deliveries: Delivery[] = [];
  for (let more = true; more;) {
    const { data, error } = await db.from("notification_email_deliveries")
      .select("id, family_id, notification_id, person_id, mail_id, attempt_count")
      .eq("status", "pending").lte("next_attempt_at", now.toISOString())
      .order("created_at", { ascending: true }).order("id", { ascending: true })
      .range(deliveries.length, deliveries.length + PAGE - 1);
    if (error) throw error;
    deliveries.push(...(data ?? []));
    more = data?.length === PAGE;
  }
  const byId = new Map<string, QueuedNotification>();
  for (const ids of inChunks([...new Set(deliveries.map((d) => d.notification_id))])) {
    const { data: rows, error: readError } = await db.from("scheduled_notifications")
      .select("id, family_id, notification_type, scheduled_for, title, body, data, processed, related_entity_type, related_entity_id")
      .in("id", ids);
    if (readError) throw readError;
    for (const row of (rows ?? []) as QueuedNotification[]) byId.set(row.id, row);
  }
  return deliveries
    .flatMap((delivery) => {
      const notification = byId.get(delivery.notification_id);
      return notification ? [{ delivery, notification }] : [];
    })
    .sort((a, b) => Date.parse(a.notification.scheduled_for) - Date.parse(b.notification.scheduled_for));
}

/** Writes to these deliveries while they are `from`, and returns those it changed. */
async function move(db: Db, ids: string[], from: Deliveries["Row"]["status"][], change: Deliveries["Update"], now: Date): Promise<string[]> {
  const moved: string[] = [];
  for (const some of inChunks(ids)) {
    const { data, error } = await db.from("notification_email_deliveries")
      .update({ ...change, updated_at: now.toISOString() }).in("id", some).in("status", from).select("id");
    if (error) throw error;
    moved.push(...(data ?? []).map((row) => row.id));
  }
  return moved;
}

/** The person's address as it is now, or null when they are gone or no longer want this. */
async function currentRecipient(db: Db, { delivery, notification }: Mailing): Promise<string | null> {
  const [person, settings] = await Promise.all([
    db.from("people").select("id, is_child").eq("id", delivery.person_id).eq("family_id", delivery.family_id).is("deleted_at", null).maybeSingle(),
    db.from("person_email_settings").select("*").eq("person_id", delivery.person_id).eq("family_id", delivery.family_id).maybeSingle(),
  ]);
  const failed = person.error ?? settings.error;
  if (failed) throw failed;
  if (!person.data || !settings.data || !isAddressee(notification, person.data)) return null;
  return emailRecipientFor(settings.data, notification.notification_type);
}

/**
 * Without the wishes a parent has answered or the child has withdrawn since.
 * A push is sent once and at once; a mail that is tried again can be an hour
 * late. When it cannot be looked up, the mail goes out, as for events.
 */
async function dropSettledWishes(db: Db, notifications: QueuedNotification[]): Promise<QueuedNotification[]> {
  const wishOf = (n: QueuedNotification) => (n.notification_type === REWARD_REQUESTED ? n.related_entity_id : null);
  const ids = notifications.map(wishOf).filter((id): id is string => id !== null);
  const waiting = new Set<string>();
  for (const some of inChunks([...new Set(ids)])) {
    const { data, error } = await db.from("point_redemptions").select("id").in("id", some).eq("status", "pending");
    if (error) {
      console.error(`[${JOB}] Could not verify reward requests, sending anyway: ${errorText(error)}`);
      return notifications;
    }
    for (const row of data ?? []) waiting.add(row.id);
  }
  return notifications.filter((n) => {
    const id = wishOf(n);
    return id === null || waiting.has(id);
  });
}

/** The notifications that are still true: by the same rules as for a push, and no wish that is settled. */
async function stillCurrent(db: Db, group: Mailing[], now: Date): Promise<Mailing[]> {
  const outdated = new Set(outdatedPushes(group.map((m) => m.notification), now));
  const { kept } = await dropStaleEventReminders(db, group.map((m) => m.notification).filter((n) => !outdated.has(n.id)), JOB);
  const ids = new Set((await dropSettledWishes(db, kept)).map((n) => n.id));
  return group.filter((m) => ids.has(m.notification.id));
}

async function composeMail(db: Db, notifications: QueuedNotification[]): Promise<{ subject: string; body: string }> {
  const familyId = notifications[0].family_id;
  const [{ locale, clockLocale }, timeZone] = await Promise.all([getFamilyFormat(familyId, db), readFamilyTimeZone(familyId, db)]);
  const { title, body } = buildNotificationPayload(
    notifications[0].notification_type, notifications, getPushTranslator(locale), clockLocale, timeZone, "mail");
  return { subject: title, body: `${body}\n\n-- \n${getTranslator(locale, "mail")("footer")}\n` };
}

async function sendGroup(
  db: Db, group: Mailing[], server: SmtpConfig | null, now: () => Date,
): Promise<MailTotals & { serverDown: boolean }> {
  const outcome = { sent: 0, failed: 0, skipped: 0, serverDown: false };
  const skip = async (mailings: Mailing[], reason: string) => {
    if (mailings.length === 0) return;
    outcome.skipped += (await move(db, mailings.map((m) => m.delivery.id), ["pending"], { status: "skipped", last_error: reason }, now())).length;
  };

  const recipient = server && await currentRecipient(db, group[0]);
  if (!server || !recipient) {
    await skip(group, server ? "not_wanted" : "no_mail_server");
    return outcome;
  }
  const current = await stillCurrent(db, group, now());
  await skip(group.filter((m) => !current.includes(m)), "outdated");
  if (current.length === 0) return outcome;
  const mail = await composeMail(db, current.map((m) => m.notification));

  const mailId = current[0].delivery.mail_id ?? randomUUID();
  const attempt = Math.max(...current.map((m) => m.delivery.attempt_count)) + 1;
  if (attempt > MAX_ATTEMPTS) {
    await move(db, current.map((m) => m.delivery.id), ["pending"], { status: "failed" }, now());
    return { ...outcome, failed: 1 };
  }
  const ids = current.map((m) => m.delivery.id);
  const claimed = await move(db, ids, ["pending"], { status: "claimed", mail_id: mailId, attempt_count: attempt }, now());
  // Another run has them, or a part of them: that run's mail has them all.
  if (claimed.length < ids.length) {
    await move(db, claimed, ["claimed"], { status: "pending", mail_id: current[0].delivery.mail_id, attempt_count: attempt - 1 }, now());
    return outcome;
  }

  try {
    await sendSmtpEmail(server, { to: recipient, ...mail, messageId: mailId }, {
      beforeData: async () => {
        const marked = await move(db, ids, ["claimed"], { status: "sending" }, now());
        if (marked.length < ids.length) throw new Error("the deliveries are no longer this run's");
      },
    });
  } catch (error) {
    const final = (error instanceof SmtpError && error.permanent) || attempt >= MAX_ATTEMPTS;
    const reason = error instanceof SmtpError ? error.message : "not_sent";
    console.error(`[${JOB}] Mail ${mailId} of family ${group[0].delivery.family_id}, try ${attempt}: ${error instanceof SmtpError ? reason : errorText(error)}`);
    await move(db, ids, ["claimed", "sending"], {
      status: final ? "failed" : "pending",
      last_error: reason,
      next_attempt_at: new Date(now().getTime() + RETRY_MINUTES[Math.min(attempt, RETRY_MINUTES.length) - 1] * MINUTE_MS).toISOString(),
    }, now());
    return { ...outcome, failed: 1, serverDown: error instanceof SmtpError && error.concernsServer };
  }
  await markSent(db, ids, now);
  return { ...outcome, sent: 1 };
}

/** Notes that the mail is out. It is, whether or not this can be written, so this never throws. */
async function markSent(db: Db, ids: string[], now: () => Date): Promise<void> {
  for (let again = 0; ; again++) {
    try {
      await move(db, ids, ["sending"], { status: "sent", sent_at: now().toISOString(), last_error: null }, now());
      return;
    } catch (error) {
      if (again >= 2) {
        console.error(`[${JOB}] A mail went out, but that could not be noted; it is not sent again: ${errorText(error)}`);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}
