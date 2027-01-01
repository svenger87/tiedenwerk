import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/db/server";
import { getStoredSecrets } from "@/lib/integration-secrets";
import { requireCronAuth } from "@/lib/cron-auth";
import { recordJobRun } from "@/lib/job-runs";
import { emailRecipientFor } from "@/lib/email/preferences";
import { outdatedPushes } from "@/lib/notifications/delivery";
import { sendSmtpEmail, type SmtpConfig } from "@/lib/email/smtp";

export const dynamic = "force-dynamic";
const MAX_ATTEMPTS = 5;
const RETRY_MINUTES = [1, 5, 15, 60, 240];
const RETENTION_DAYS = 30;

type Notification = {
  id: string; family_id: string; notification_type: string; scheduled_for: string;
  title: string; body: string | null; data: Record<string, string> | null; processed: boolean;
  related_entity_type: string | null; related_entity_id: string | null;
};
type Delivery = {
  id: string; family_id: string; notification_id: string; recipient: string; attempt_count: number;
};

function smtpConfig(value: unknown): SmtpConfig | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.host !== "string" || typeof v.username !== "string" || typeof v.password !== "string"
    || typeof v.fromAddress !== "string" || !Number.isInteger(Number(v.port))) return null;
  return { host: v.host, port: Number(v.port), username: v.username, password: v.password,
    fromAddress: v.fromAddress, fromName: typeof v.fromName === "string" ? v.fromName : "Tiedenwerk" };
}

async function enqueueDueNotifications(db: ReturnType<typeof createAdminClient>) {
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 86_400_000).toISOString();
  const { data: notifications, error } = await db.from("scheduled_notifications")
    .select("id,family_id,notification_type,scheduled_for,title,body,data,processed,related_entity_type,related_entity_id")
    .gte("scheduled_for", cutoff).lte("scheduled_for", new Date().toISOString())
    .order("scheduled_for", { ascending: false }).limit(500);
  if (error) throw error;
  const fetched = (notifications ?? []) as Notification[];
  const outdated = new Set(outdatedPushes(fetched, new Date()));
  let rows = fetched.filter(row => !outdated.has(row.id));
  const eventIds = [...new Set(rows.filter(row => row.related_entity_type === "event" && row.related_entity_id && row.data?.start_at).map(row => row.related_entity_id as string))];
  if (eventIds.length) {
    const { data: events, error: eventError } = await db.from("events").select("id,start_at").in("id", eventIds);
    if (eventError) throw eventError;
    const starts = new Map((events ?? []).map(event => [event.id, event.start_at]));
    rows = rows.filter(row => {
      if (row.related_entity_type !== "event" || !row.related_entity_id || !row.data?.start_at) return true;
      const currentStart = starts.get(row.related_entity_id);
      return Boolean(currentStart) && Date.parse(currentStart as string) === Date.parse(row.data.start_at);
    });
  }
  const familyIds = [...new Set(rows.map(row => row.family_id))];
  if (!familyIds.length) return 0;
  const { data: people, error: peopleError } = await db.from("people")
    .select("id,family_id,is_child,email,email_notifications_enabled,email_shopping_collaborative,email_todo_collaborative,email_todo_reminders,email_calendar_reminders,email_birthday_reminders,email_meal_prep_reminders,email_reward_requests")
    .in("family_id", familyIds).is("deleted_at", null);
  if (peopleError) throw peopleError;
  const sourceDeviceIds = [...new Set(rows.map(row => row.data?.source_device_id).filter((id): id is string => Boolean(id)))];
  const devicePerson = new Map<string, string | null>();
  if (sourceDeviceIds.length) {
    const { data: devices, error: devicesError } = await db.from("devices").select("id,person_id").in("id", sourceDeviceIds);
    if (devicesError) throw devicesError;
    for (const device of devices ?? []) devicePerson.set(device.id, device.person_id ?? null);
  }
  const deliveries: Array<{ family_id: string; notification_id: string; person_id: string; recipient: string }> = [];
  for (const notification of rows) {
    const sourcePersonId = notification.data?.source_device_id ? devicePerson.get(notification.data.source_device_id) : null;
    for (const person of people ?? []) {
      if (person.family_id !== notification.family_id) continue;
      if (sourcePersonId && person.id === sourcePersonId) continue;
      if (notification.notification_type === "reward_requested" && person.is_child === true) continue;
      if (notification.notification_type === "reward_decided" && person.id !== notification.data?.target_person_id) continue;
      const recipient = emailRecipientFor(person, notification.notification_type);
      if (recipient) deliveries.push({ family_id: notification.family_id, notification_id: notification.id, person_id: person.id, recipient });
    }
  }
  if (!deliveries.length) return 0;
  const { error: insertError } = await db.from("notification_email_deliveries")
    .upsert(deliveries, { onConflict: "notification_id,person_id", ignoreDuplicates: true });
  if (insertError) throw insertError;
  return deliveries.length;
}

async function run() {
  const db = createAdminClient();
  let queued = 0;
  try { queued = await enqueueDueNotifications(db); }
  catch (error) { console.error("[process-email-notifications] Enqueue failed", error); }

  const { data: claimed, error: claimError } = await db.rpc("claim_notification_email_deliveries", { p_limit: 25 });
  if (claimError) {
    console.error("[process-email-notifications] Claim failed", claimError);
    return NextResponse.json({ error: "email_queue_claim_failed", queued }, { status: 500 });
  }
  const deliveries = (claimed ?? []) as Delivery[];
  if (!deliveries.length) return NextResponse.json({ queued, sent: 0, failed: 0 });

  const notificationIds = [...new Set(deliveries.map(row => row.notification_id))];
  const { data: notifications, error: notificationError } = await db.from("scheduled_notifications")
    .select("id,title,body,notification_type,data").in("id", notificationIds);
  if (notificationError) throw notificationError;
  const notificationById = new Map((notifications ?? []).map(row => [row.id, row]));
  const configs = new Map<string, SmtpConfig | null>();
  let sent = 0;
  let failed = 0;
  for (const delivery of deliveries) {
    try {
      if (!configs.has(delivery.family_id)) configs.set(delivery.family_id, smtpConfig(await getStoredSecrets(delivery.family_id, "smtp_mail")));
      const config = configs.get(delivery.family_id);
      const notification = notificationById.get(delivery.notification_id);
      if (!config || !notification) throw new Error(!config ? "smtp_not_configured" : "notification_missing");
      const data = notification.data as Record<string, string> | null;
      const reward = data?.reward_icon ? `${data.reward_icon} ` : "";
      const detail = notification.notification_type === "reward_requested"
        ? `${data?.child_name ?? "A child"} would like ${reward}${data?.reward_title ?? "a reward"} (${data?.cost_points ?? "?"} points).`
        : notification.notification_type === "reward_decided"
          ? `Your request for ${reward}${data?.reward_title ?? "a reward"} was ${data?.status === "approved" ? "approved" : "declined"}.`
          : notification.body?.trim();
      const body = [detail, "", "—", "Tiedenwerk"].filter(Boolean).join("\n");
      await sendSmtpEmail(config, delivery.recipient, notification.title, body);
      const { error } = await db.from("notification_email_deliveries").update({ status: "sent", sent_at: new Date().toISOString(), last_error: null, updated_at: new Date().toISOString() }).eq("id", delivery.id);
      if (error) throw error;
      sent++;
    } catch (error) {
      const message = error instanceof Error ? error.message : "email_delivery_failed";
      const notConfigured = message === "smtp_not_configured";
      const attempt = Math.max(1, delivery.attempt_count);
      const terminal = !notConfigured && attempt >= MAX_ATTEMPTS;
      const retryMinutes = notConfigured ? 10 : RETRY_MINUTES[Math.min(attempt - 1, RETRY_MINUTES.length - 1)];
      const { error: updateError } = await db.from("notification_email_deliveries").update({
        status: terminal ? "failed" : "pending",
        attempt_count: notConfigured ? Math.max(0, attempt - 1) : attempt,
        next_attempt_at: new Date(Date.now() + retryMinutes * 60_000).toISOString(),
        last_error: message.slice(0, 300), updated_at: new Date().toISOString(),
      }).eq("id", delivery.id);
      if (updateError) console.error("[process-email-notifications] Could not update failed delivery", updateError);
      failed++;
      console.error("[process-email-notifications] Delivery failed", { deliveryId: delivery.id, attempt, error: message });
    }
  }
  return NextResponse.json({ queued, sent, failed });
}

export async function POST(request: NextRequest) {
  const denied = await requireCronAuth(request);
  if (denied) return denied;
  return recordJobRun("process-email-notifications", () => run());
}
