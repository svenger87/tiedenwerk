import type { createAdminClient } from "@/lib/db/server";
import type { QueuedNotification } from "./payload";

/**
 * Split queued reminders into those still worth sending and those whose event
 * has been deleted or moved.
 *
 * Only calendar reminders are checked — they are the ones that carry a start
 * time, and the only ones a user can invalidate by editing something after
 * the reminder was queued. Anything else passes through untouched.
 *
 * A lookup failure keeps the reminder. Sending a reminder for an event that
 * did happen is a much smaller harm than silently swallowing every reminder
 * because a query failed.
 */
export async function dropStaleEventReminders<R extends Pick<QueuedNotification, "id" | "data" | "related_entity_type" | "related_entity_id">>(
  db: ReturnType<typeof createAdminClient>,
  pending: R[],
  job: string,
): Promise<{ kept: R[]; stale: string[] }> {
  const eventReminders = pending.filter(
    (n) => n.related_entity_type === "event" && n.related_entity_id,
  );
  if (eventReminders.length === 0) return { kept: pending, stale: [] };

  const ids = [...new Set(eventReminders.map((n) => n.related_entity_id as string))];
  const { data, error } = await db
    .from("events")
    .select("id, start_at")
    .in("id", ids);

  if (error) {
    console.error(`[${job}] Could not verify events, sending anyway:`, error);
    return { kept: pending, stale: [] };
  }

  const startById = new Map<string, string>(
    (data ?? []).map((e) => [e.id, e.start_at]),
  );

  const stale = new Set<string>();
  for (const reminder of eventReminders) {
    const currentStart = startById.get(reminder.related_entity_id as string);

    // Event deleted.
    if (!currentStart) {
      stale.add(reminder.id);
      continue;
    }

    // Event moved. The scheduler adds a fresh row for the new start_at, so
    // without this the user gets both — one at the old time, one at the new.
    const scheduledStart = reminder.data?.start_at;
    if (scheduledStart && new Date(scheduledStart).getTime() !== new Date(currentStart).getTime()) {
      stale.add(reminder.id);
    }
  }

  return {
    kept: pending.filter((n) => !stale.has(n.id)),
    stale: [...stale],
  };
}
