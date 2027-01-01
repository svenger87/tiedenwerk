import type { createAdminClient } from "@/lib/db/server";
import { DEFAULT_EVENT_REMINDER_MINUTES, outdatedPushes } from "@/lib/notifications/delivery";
import type { QueuedNotification } from "@/lib/notifications/payload";
import { audienceFor } from "@/lib/notifications/rewards";
import { mailServers } from "./config";
import { emailPreferenceColumn, emailRecipientFor } from "./preferences";

type Db = ReturnType<typeof createAdminClient>;

/** Notifications looked at in one run; the rest waits for the next, 30 seconds on. */
const PER_RUN = 200;
/** Ids in one filter: they travel in the request's address. */
export const IDS_PER_QUERY = 100;

export function inChunks<T>(values: readonly T[], size = IDS_PER_QUERY): T[][] {
  return Array.from({ length: Math.ceil(values.length / size) }, (_, i) => values.slice(i * size, (i + 1) * size));
}

/**
 * Whether a queued notification is one mails are sent for. Pushes about an
 * event are queued once for every lead time a device of the family chose;
 * the mail goes with the default one alone, so there is one for each event.
 */
function isForMail(n: QueuedNotification): boolean {
  if (!emailPreferenceColumn(n.notification_type)) return false;
  const lead = n.data?.reminder_minutes;
  return n.notification_type !== "calendar_reminder" || lead === undefined || lead === String(DEFAULT_EVENT_REMINDER_MINUTES);
}

/** Whether a notification is meant for this person: a reward's request is for grown-ups, its answer for the child. */
export function isAddressee(
  n: Pick<QueuedNotification, "notification_type" | "data">,
  person: { id: string; is_child: boolean | null },
): boolean {
  const audience = audienceFor(n.notification_type, n.data);
  if (audience.kind === "parents") return person.is_child !== true;
  if (audience.kind === "owner") return audience.personId === person.id;
  return true;
}

/**
 * Decides, once for each notification that has come due, who gets it by mail.
 *
 * Once (`mail_checked`), so that a mail server set up or a switch turned on
 * later sends nothing from before: without a server nothing is queued at all.
 * The push job's own mark, `processed`, is not touched and not looked at.
 * Throws when something cannot be read; the notifications then wait for the
 * next run.
 */
export async function queueDueMails(db: Db, now: Date): Promise<number> {
  const { data, error } = await db
    .from("scheduled_notifications")
    .select("id, family_id, notification_type, scheduled_for, title, body, data, processed, related_entity_type, related_entity_id")
    .eq("mail_checked", false)
    .lte("scheduled_for", now.toISOString())
    .order("scheduled_for", { ascending: true })
    .limit(PER_RUN);
  if (error) throw error;
  const due = (data ?? []) as QueuedNotification[];
  if (due.length === 0) return 0;

  const servers = await mailServers(db, [...new Set(due.map((n) => n.family_id))]);
  const outdated = new Set(outdatedPushes(due, now));
  const wanted = due.filter((n) => servers.has(n.family_id) && isForMail(n) && !outdated.has(n.id));
  const deliveries = wanted.length > 0 ? await recipientsOf(db, wanted) : [];
  for (const rows of inChunks(deliveries, 500)) {
    const { error: insertError } = await db
      .from("notification_email_deliveries")
      .upsert(rows, { onConflict: "notification_id,person_id", ignoreDuplicates: true });
    if (insertError) throw insertError;
  }
  for (const ids of inChunks(due.map((n) => n.id))) {
    const { error: markError } = await db.from("scheduled_notifications").update({ mail_checked: true }).in("id", ids);
    if (markError) throw markError;
  }
  return deliveries.length;
}

async function recipientsOf(db: Db, notifications: QueuedNotification[]) {
  const familyIds = [...new Set(notifications.map((n) => n.family_id))];
  const deviceIds = [...new Set(notifications.map((n) => n.data?.source_device_id).filter((id): id is string => Boolean(id)))];
  const [people, settings, devices] = await Promise.all([
    db.from("people").select("id, family_id, is_child").in("family_id", familyIds).is("deleted_at", null),
    db.from("person_email_settings").select("*").in("family_id", familyIds).eq("email_notifications_enabled", true),
    deviceIds.length > 0 ? db.from("devices").select("id, person_id").in("id", deviceIds) : { data: [], error: null },
  ]);
  const failed = people.error ?? settings.error ?? devices.error;
  if (failed) throw failed;
  const settingsOf = new Map((settings.data ?? []).map((row) => [row.person_id, row]));
  const ownerOf = new Map((devices.data ?? []).map((device) => [device.id, device.person_id]));

  return notifications.flatMap((n) => {
    // Whoever did it on their own device knows.
    const doneBy = ownerOf.get(n.data?.source_device_id ?? "");
    return (people.data ?? [])
      .filter((person) => {
        const own = settingsOf.get(person.id);
        return person.family_id === n.family_id && person.id !== doneBy && isAddressee(n, person)
          && own !== undefined && emailRecipientFor(own, n.notification_type) !== null;
      })
      .map((person) => ({ family_id: n.family_id, notification_id: n.id, person_id: person.id }));
  });
}
