import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/db/server";
import { sendPushToMultiple, isVapidConfigured, DatabaseSubscription, deactivateGoneSubscriptions } from "@/lib/push-sender";
import type { PushSubscription } from "@/types/database";
import { isTodoReminderDue } from "@/lib/todo-recurrence";
import type { TurnFields } from "@/lib/todo-turns";
import { getFamilyLocale } from "@/lib/family-locale";
import { getPushTranslator } from "@/lib/notifications/messages";
import { clockTime, eligibleFromRead } from "@/lib/notifications/delivery";
import { serverTimeZone } from "@/lib/family-time";
import { isValidTimeZone } from "@/lib/integration-event-input";
import { requireCronAuth } from "@/lib/cron-auth";

export const dynamic = "force-dynamic";


interface TodoRow extends TurnFields {
  id: string;
  family_id: string;
  title: string;
  completed: boolean;
  due_date: string | null;
  recurrence: string | null;
  last_completed: string | null;
  created_at: string | null;
}

export async function POST(request: NextRequest) {
  // Validate cron secret
  const denied = await requireCronAuth(request);
  if (denied) return denied;

  if (!isVapidConfigured()) {
    return NextResponse.json({ error: "Push not configured" }, { status: 503 });
  }

  console.log("[todo-reminders] Starting daily reminder check");

  const db = createAdminClient();

  // Get all families that have active push subscriptions
  const { data: familySubs, error: familySubsError } = await db
    .from("push_subscriptions")
    .select("family_id")
    .eq("is_active", true);

  // Unreadable is not "nobody subscribed": this runs once a day, so a failure
  // reported as done would lose the day's reminder without a trace.
  if (familySubsError) {
    console.error("[todo-reminders] Could not read push subscriptions:", familySubsError);
    return NextResponse.json({ error: "Failed to read push subscriptions" }, { status: 500 });
  }

  if (!familySubs || familySubs.length === 0) {
    return NextResponse.json({ processed: 0, sent: 0 });
  }

  const familyIdSet = new Set<string>();
  for (const s of familySubs as { family_id: string }[]) {
    familyIdSet.add(s.family_id);
  }
  const familyIds = Array.from(familyIdSet);

  let totalSent = 0;
  let totalFailed = 0;
  /** Logs a family whose data could not be read; the others still get theirs. */
  const unreadable = (familyId: string, what: string, error: unknown) => {
    console.error(`[todo-reminders] Could not read ${what} of family ${familyId}, no reminder sent:`, error);
    totalFailed++;
  };

  for (const familyId of familyIds) {
    // Fetch open todos for this family
    const { data: todosData, error: todosError } = await db
      .from("todos")
      .select("*")
      .eq("family_id", familyId)
      .eq("completed", false)
      // The service role sees the recycle bin too; a binned task is gone.
      .is("deleted_at", null);

    const todos = (todosData || []) as TodoRow[];

    // Also include recurring todos (they might have completed=false but need checking)
    const { data: recurringData, error: recurringError } = await db
      .from("todos")
      .select("*")
      .eq("family_id", familyId)
      .neq("recurrence", "once")
      .not("recurrence", "is", null)
      .is("deleted_at", null);

    if (todosError || recurringError) {
      unreadable(familyId, "the tasks", todosError ?? recurringError);
      continue;
    }

    const recurringTodos = (recurringData || []) as TodoRow[];

    // Merge and deduplicate
    const allTodos = new Map<string, TodoRow>();
    for (const t of [...todos, ...recurringTodos]) {
      allTodos.set(t.id, t);
    }

    // "Today" for a picked-weekday task is the family's day: its timezone
    // setting when it has one (as the attention engine reads it), else the
    // server's own clock.
    const { data: timeZoneSetting, error: timeZoneError } = await db
      .from("settings")
      .select("value")
      .eq("family_id", familyId)
      .eq("key", "timezone")
      .maybeSingle();
    if (timeZoneError) {
      unreadable(familyId, "the time zone", timeZoneError);
      continue;
    }
    const timeZone = typeof timeZoneSetting?.value === "string" ? timeZoneSetting.value : null;

    // One rule with the task list and the badge, on the family's day.
    const now = new Date();
    const dueTodos = Array.from(allTodos.values()).filter((todo) => isTodoReminderDue(todo, now, timeZone));

    if (dueTodos.length === 0) continue;

    // Get subscriptions for this family
    const { data: subsData, error: subsError } = await db
      .from("push_subscriptions")
      .select("*")
      .eq("family_id", familyId)
      .eq("is_active", true);

    if (subsError) {
      unreadable(familyId, "the push subscriptions", subsError);
      continue;
    }

    const subscriptions = (subsData || []) as PushSubscription[];
    if (subscriptions.length === 0) continue;

    // Check preferences
    const prefsRead = await db
      .from("notification_preferences")
      .select("device_id, todo_reminders, quiet_hours_enabled, quiet_hours_start, quiet_hours_end")
      .eq("family_id", familyId);

    // Quiet hours on the family's clock (lib/notifications/delivery.ts):
    // its timezone setting when valid, else the server's, as familyTimeZone.
    const quietZone = isValidTimeZone(timeZone) ? timeZone : serverTimeZone();
    const currentTime = clockTime(new Date(), quietZone);

    // Unreadable preferences: nobody (eligibleFromRead logs it).
    if (prefsRead.error) totalFailed++;
    const eligible = eligibleFromRead(subscriptions, prefsRead, "todo_reminder", currentTime);

    if (eligible.length === 0) continue;

    // In the family's language (RFC-015 §4.1); this was German for everyone.
    const tPush = getPushTranslator(await getFamilyLocale(familyId, db));
    const title = tPush("todoDueTitle", { count: dueTodos.length });

    const body = dueTodos.length <= 3
      ? dueTodos.map((t) => t.title).join(", ")
      : `${dueTodos.slice(0, 3).map((t) => t.title).join(", ")} ${tPush("moreSuffix", { count: dueTodos.length - 3 })}`;

    const result = await sendPushToMultiple(eligible as DatabaseSubscription[], {
      title,
      body,
      tag: `todo-reminder-${new Date().toISOString().slice(0, 10)}`,
      url: "/todos",
    });

    totalSent += result.sent;

    await deactivateGoneSubscriptions(db, result.deactivated, "todo-reminders");
  }

  console.log(`[todo-reminders] Done. Sent ${totalSent} notifications across ${familyIds.length} families, ${totalFailed} failed`);

  return NextResponse.json(
    {
      processed: familyIds.length,
      sent: totalSent,
      failed: totalFailed,
      timestamp: new Date().toISOString(),
    },
    { status: totalFailed > 0 ? 500 : 200 },
  );
}
