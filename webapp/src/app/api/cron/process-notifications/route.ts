import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/db/server";
import { sendPushToMultiple, isVapidConfigured, DatabaseSubscription, deactivateGoneSubscriptions } from "@/lib/push-sender";
import { getPushTranslator } from "@/lib/notifications/messages";
import { buildNotificationPayload, type QueuedNotification } from "@/lib/notifications/payload";
import { dropStaleEventReminders } from "@/lib/notifications/stale-events";
import { getFamilyFormat } from "@/lib/family-locale";
import { recordHeartbeat } from "@/lib/heartbeat";
import { endedCameraPushes } from "@/lib/camera-takeover";
import { stalePushes as staleTimerPushes, type TimerPushCheck } from "@/lib/timers";
import { desktopOutbox } from "@/lib/notifications/desktop-outbox";
import { databaseInbox, retentionCutoff } from "@/lib/notifications/inbox";
import type { PushSubscription } from "@/types/database";
import { clockTime, eligibleFromRead, getPreferenceColumn, outdatedPushes, subscriptionsForLead, type DevicePreferences } from "@/lib/notifications/delivery";
import { readFamilyTimeZone } from "@/lib/family-time";
import { NOTHING_SENT, deliverGroups, type GroupOutcome } from "@/lib/notifications/group-delivery";
import { audienceFor, batchKey, filterAudience, type DeviceOwnerRow } from "@/lib/notifications/rewards";
import { requireCronAuth } from "@/lib/cron-auth";
import { recordJobRun } from "@/lib/job-runs";

export const dynamic = "force-dynamic";

/**
 * POST /api/cron/process-notifications
 * Polls scheduled_notifications for unprocessed rows, batches by family+type,
 * respects preferences/quiet hours, sends push notifications, marks processed.
 *
 * Called by Ofelia cron every 30 seconds.
 */
/**
 * The timers the queued timer pushes are for, as they are now; null when the
 * read failed, so every push is kept (lib/timers.ts stalePushes).
 */
async function readTimersFor(db: any, pending: QueuedNotification[]): Promise<TimerPushCheck[] | null> {
  const ids = [...new Set(pending.filter((n) => n.notification_type === "timer" && n.related_entity_id).map((n) => n.related_entity_id as string))];
  if (ids.length === 0) return [];
  const { data, error } = await db
    .from("timers")
    .select("id, started_at, duration_seconds, paused_at, paused_seconds, dismissed_at")
    .in("id", ids);
  if (error) {
    console.error("[process-notifications] Could not verify timers, sending anyway:", error);
    return null;
  }
  return (data ?? []) as TimerPushCheck[];
}

// How long a delivered notification is kept, and how often we bother looking.
const RETENTION_DAYS = 30;
const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

// Module scope, so it survives between requests in the same server process and
// resets on deploy. Losing it just means one extra sweep after a restart.
let lastSweepAt = 0;

/**
 * Delete delivered notifications older than the retention window.
 *
 * Nothing ever removed these rows. The queue is written by database triggers
 * on every shopping item and every todo, plus one row per calendar reminder,
 * birthday and meal plan — a couple of rows a day for an ordinary family, none
 * of which are read again once processed, all of which sit in a table every
 * request has to scan past. Over a few years of a dashboard that is meant to
 * run untouched, that is the table that quietly grows.
 *
 * This lives here rather than in a database job because the row lifecycle
 * already lives here: this route is what marks rows processed, and it is
 * already scheduled. Adding pg_cron entries or another ofelia job would mean a
 * second thing to configure, and one more place to look when notifications
 * misbehave.
 *
 * Thirty days is far outside every scheduler's idempotency lookback — the
 * calendar scheduler matches an existing row on the event's exact start_at
 * (written minutes before the event), the task and meal-prep schedulers only
 * ask whether they already enqueued something for *today*, and the birthday
 * one looks back 28 days at most (lib/birthday.ts LATE_DAYS). So a deleted
 * row can never cause a duplicate send.
 *
 * Failure is logged and swallowed. Housekeeping must never stop delivery.
 */
async function sweepOldNotifications(db: ReturnType<typeof createAdminClient>): Promise<void> {
  const now = Date.now();
  if (now - lastSweepAt < SWEEP_INTERVAL_MS) return;
  lastSweepAt = now;

  const cutoff = new Date(now - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();

  // Only processed rows: a due row is always processed within a run or two,
  // sent or, when it is too old or nobody can be told, retired.
  const { error: queueError } = await db
    .from("scheduled_notifications")
    .delete()
    .eq("processed", true)
    .lt("scheduled_for", cutoff);

  if (queueError) {
    console.error("[process-notifications] Retention sweep (queue) failed:", queueError);
  }

  const { error: logError } = await db
    .from("notification_logs")
    .delete()
    .lt("created_at", cutoff);

  if (logError) {
    console.error("[process-notifications] Retention sweep (logs) failed:", logError);
  }

  // The desktop app's outbox (RFC-025 §14): a row is handed out within an
  // hour or never, so a day keeps every one long past its use.
  await desktopOutbox()
    .sweep(new Date(now - 24 * 60 * 60 * 1000))
    .catch((err) => console.error("[process-notifications] Retention sweep (desktop outbox) failed:", err));

  // The notification area (RFC-026 §2): what each device was sent, 14 days.
  await databaseInbox(() => db)
    .sweep(retentionCutoff(new Date(now)))
    .catch((err) => console.error("[process-notifications] Retention sweep (notification area) failed:", err));
}

export async function POST(request: NextRequest) {
  // Validate cron secret
  const denied = await requireCronAuth(request);
  if (denied) return denied;
  return recordJobRun("process-notifications", () => run());
}

async function run(): Promise<Response> {
  // This job runs every 30 seconds, which is what makes it the useful
  // heartbeat: the daily jobs would leave /api/health unable to tell "the
  // worker is down" from "it is not 08:00 yet".
  //
  // After the secret check, so an unauthenticated caller cannot fake a healthy
  // worker. Before the work, so a worker that is running but failing still
  // reports as alive — "not running" and "running and erroring" have different
  // fixes and should not look identical from outside.
  await recordHeartbeat();

  const db = createAdminClient();

  await sweepOldNotifications(db);

  // The triggers that fill the queue fire whether or not push is set up. An
  // install without it retires what is due, for the sweep above to delete
  // later: the queue does not grow, and keys added one day do not set off
  // everything that happened before them. Not a failure of the job.
  if (!isVapidConfigured()) {
    const { error } = await db
      .from("scheduled_notifications")
      .update({ processed: true })
      .eq("processed", false)
      .lte("scheduled_for", new Date().toISOString());
    if (error) {
      console.error("[process-notifications] Could not retire the queue:", error);
      return NextResponse.json({ error: "Failed to retire notifications" }, { status: 500 });
    }
    return NextResponse.json({ processed: 0, sent: 0, skipped: "push_not_configured" });
  }

  // Fetch all unprocessed notifications scheduled for now or earlier
  const { data: pendingData, error: fetchError } = await db
    .from("scheduled_notifications")
    .select("*")
    .eq("processed", false)
    .lte("scheduled_for", new Date().toISOString())
    .order("scheduled_for", { ascending: true })
    .limit(200);

  if (fetchError) {
    console.error("[process-notifications] Error fetching pending:", fetchError);
    return NextResponse.json({ error: "Failed to fetch pending notifications" }, { status: 500 });
  }

  const allPending = (pendingData || []) as QueuedNotification[];

  if (allPending.length === 0) {
    return NextResponse.json({ processed: 0, sent: 0 });
  }

  // What lay in the queue while the server was down, and is old news now.
  const outdated = outdatedPushes(allPending, new Date());

  // A queued reminder is a snapshot of an event taken up to ten minutes
  // earlier. Nothing rechecked it before sending, so a cancelled appointment
  // still announced itself at the old time, and a rescheduled one announced
  // itself twice — once from the stale row, once from the fresh row the
  // scheduler correctly added for the new start.
  //
  // scheduled_notifications.related_entity_id has no foreign key (it points
  // at whichever table related_entity_type names), so there's no cascade to
  // lean on. Check the event is still there, and still starts when this row
  // was written for, right before sending.
  const { kept: current, stale: staleReminders } = await dropStaleEventReminders(db, allPending.filter((n) => !outdated.includes(n.id)), "process-notifications");

  // A camera push says the camera is live on the screens now. Once the
  // takeover it announces has ended that is no longer true, so a tick that
  // runs late — or a worker that was down for a while — drops it instead.
  const endedCameras = endedCameraPushes(current, new Date());
  // A timer push is a snapshot of the timer's end when it was queued; two
  // screens pausing, resuming or dismissing at once could leave one queued
  // for a timer that is dismissed, paused or now ends later. Read the
  // timers again and send only what still holds (lib/timers.ts).
  const staleTimers = staleTimerPushes(current, await readTimersFor(db, current));
  const pending = current.filter((n) => !endedCameras.includes(n.id) && !staleTimers.includes(n.id));
  const stale = [...staleReminders, ...endedCameras, ...staleTimers, ...outdated];

  if (stale.length > 0) {
    // Marked processed rather than deleted: the row is the record that a
    // reminder was scheduled, and the scheduler's idempotency check reads
    // rows regardless of processed state.
    const { error: staleError } = await db
      .from("scheduled_notifications")
      .update({ processed: true })
      .in("id", stale);
    if (staleError) {
      console.error("[process-notifications] Failed to retire stale reminders:", staleError);
    } else {
      console.log(
        `[process-notifications] Retired ${staleReminders.length} reminder(s) for events that were deleted or moved` +
          (outdated.length > 0 ? ` and ${outdated.length} notification(s) that came too late` : "") +
          (endedCameras.length > 0 ? ` and ${endedCameras.length} camera push(es) whose takeover had ended` : "") +
          (staleTimers.length > 0 ? ` and ${staleTimers.length} timer push(es) whose timer was dismissed, paused or moved` : ""),
      );
    }
  }

  if (pending.length === 0) {
    return NextResponse.json({ processed: stale.length, sent: 0, stale: stale.length });
  }

  // Group by family_id + notification_type, and by addressee for a push
  // that goes to one person's device (a reward decision: lib/notifications/rewards.ts).
  const groups = new Map<string, QueuedNotification[]>();
  for (const notif of pending) {
    const key = batchKey(notif);
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key)!.push(notif);
  }

  // Groups are keyed by family_id + notification_type, so the same family
  // can appear in more than one group per cron tick. Cache the resolved
  // locale per family so we hit `settings` at most once per family per run.
  const localeCache = new Map<string, ReturnType<typeof getFamilyFormat>>();
  function localeForFamily(familyId: string): ReturnType<typeof getFamilyFormat> {
    let cached = localeCache.get(familyId);
    if (!cached) {
      cached = getFamilyFormat(familyId);
      localeCache.set(familyId, cached);
    }
    return cached;
  }

  const zoneCache = new Map<string, Promise<string>>();
  function zoneForFamily(familyId: string): Promise<string> {
    let cached = zoneCache.get(familyId);
    if (!cached) {
      cached = readFamilyTimeZone(familyId, db);
      zoneCache.set(familyId, cached);
    }
    return cached;
  }

  // One group: everything up to the push, then the mark, then the push
  // (lib/notifications/group-delivery.ts says why in that order).
  async function sendGroup(
    notifications: QueuedNotification[],
    claim: () => Promise<QueuedNotification[]>,
  ): Promise<GroupOutcome> {
    const familyId = notifications[0].family_id;
    const notificationType = notifications[0].notification_type;

    // Collect source device IDs to exclude from recipients
    const sourceDeviceIds = new Set<string>();
    for (const n of notifications) {
      const srcId = n.data?.source_device_id;
      if (srcId) sourceDeviceIds.add(srcId);
    }

    // Get active subscriptions for this family, excluding source devices
    const { data: subsData, error: subsError } = await db
      .from("push_subscriptions")
      .select("*")
      .eq("family_id", familyId)
      .eq("is_active", true);

    // Unreadable is not "no devices", which would retire the group unsent.
    // Nothing is claimed yet, so throwing leaves it for the next tick.
    if (subsError) throw new Error(`could not read the push subscriptions: ${subsError.message}`);

    let subscriptions = (subsData || []) as PushSubscription[];

    // Exclude source devices
    if (sourceDeviceIds.size > 0) {
      subscriptions = subscriptions.filter(
        (sub) => !sourceDeviceIds.has(sub.device_id)
      );
    }

    // A push for some of the family's devices only: a child's reward request
    // to the parents', a decision to the child's own (lib/notifications/rewards.ts).
    const audience = audienceFor(notificationType, notifications[0].data);
    if (audience.kind !== "everyone" && subscriptions.length > 0) {
      const [{ data: devicesData, error: devicesError }, { data: childrenData, error: childrenError }] = await Promise.all([
        db.from("devices").select("id, person_id, is_kiosk").eq("family_id", familyId),
        db.from("people").select("id").eq("family_id", familyId).eq("is_child", true),
      ]);
      if (devicesError || childrenError) {
        // Unreadable: nobody rather than everybody. A request a parent misses
        // still waits in the inbox; one pushed to a sibling cannot be unsent.
        console.error("[process-notifications] Could not read device owners:", devicesError ?? childrenError);
        subscriptions = [];
      } else {
        subscriptions = filterAudience(
          subscriptions,
          audience,
          (devicesData ?? []) as DeviceOwnerRow[],
          new Set(((childrenData ?? []) as { id: string }[]).map((p) => p.id)),
        );
      }
    }

    if (subscriptions.length === 0) {
      // No recipients — marked processed anyway, by deliverGroups.
      return NOTHING_SENT;
    }

    // Check notification preferences
    const prefColumn = getPreferenceColumn(notificationType);
    const prefsRead = await db
      .from("notification_preferences")
      .select("device_id, quiet_hours_enabled, quiet_hours_start, quiet_hours_end, default_event_reminder_minutes" + (prefColumn ? `, ${prefColumn}` : ""))
      .eq("family_id", familyId);

    // Unreadable preferences: nobody, as for unreadable device owners above.
    // Quiet hours and switches cannot be honoured without them.
    // Quiet hours on the family's clock, not the server's. An unreadable zone
    // throws before the claim, so the group waits for the next tick.
    const timeZone = await zoneForFamily(familyId);
    const allowed = eligibleFromRead(subscriptions, prefsRead, notificationType, clockTime(new Date(), timeZone));
    // An event reminder is for the devices that chose its lead time.
    const eligible =
      notificationType === "calendar_reminder"
        ? subscriptionsForLead(allowed, (prefsRead.data ?? []) as unknown as DevicePreferences[], notifications[0].data?.reminder_minutes)
        : allowed;

    if (eligible.length === 0) {
      return NOTHING_SENT;
    }

    const { locale, clockLocale } = await localeForFamily(familyId);
    const t = getPushTranslator(locale);

    // Marked processed now, before the push: from here on a failure loses
    // this push rather than repeating it every tick. Only the rows this run
    // won are sent, so an overlapping run cannot send them too.
    const claimed = await claim();
    if (claimed.length === 0) return NOTHING_SENT;

    // Build notification payload
    const { title, body, tag, url } = buildNotificationPayload(notificationType, claimed, t, clockLocale, timeZone);

    const result = await sendPushToMultiple(eligible as DatabaseSubscription[], {
      title,
      body,
      tag,
      url,
    });

    await deactivateGoneSubscriptions(db, result.deactivated, "process-notifications");

    return { sent: result.sent, failed: result.failed };
  }

  const totals = await deliverGroups(groups.values(), sendGroup, {
    async claim(ids) {
      const { data, error } = await db
        .from("scheduled_notifications")
        .update({ processed: true })
        .in("id", ids)
        .eq("processed", false)
        .select("id");
      if (error) throw new Error(`could not mark ${ids.length} notification(s) processed: ${error.message ?? error}`);
      return ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
    },
  });

  if (totals.sent > 0 || totals.failed > 0 || totals.errors > 0) {
    console.log(
      `[process-notifications] Processed ${totals.processed} notifications, sent ${totals.sent}, failed ${totals.failed}` +
        (totals.errors > 0 ? `, ${totals.errors} group(s) errored` : ""),
    );
  }

  return NextResponse.json({
    processed: totals.processed,
    sent: totals.sent,
    failed: totals.failed,
    errors: totals.errors,
    timestamp: new Date().toISOString(),
  });
}
