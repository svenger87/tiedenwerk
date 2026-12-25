import { jsonObject } from "@/lib/db/json";
import type { GoogleEventsSyncResult } from "@/lib/google-calendar-sync";
import { splitSecrets } from "@/lib/integration-secrets";
import type { Json } from "@/types/database";

/**
 * What a Google sync writes back to the `google_calendar` setting, for the
 * scheduled sync and "Sync now" alike.
 */

/** The parts of the setting a sync owns. Never the family's choices. */
export interface GoogleSyncStatus {
  expiry_date?: number | null;
  last_sync?: string;
  last_auto_sync?: string;
  auto_sync_error?: string | null;
  /** Names of the calendars the last sync could not read; empty when it read them all. */
  failed_calendars?: string[];
  needs_reauth?: boolean;
}

/** Every ticked calendar failed: nothing was refreshed. */
export function everyCalendarFailed(result: Pick<GoogleEventsSyncResult, "failed">, enabledCalendars: string[]): boolean {
  return enabledCalendars.length > 0 && result.failed.length >= enabledCalendars.length;
}

/**
 * The status after a sync that ran to its end. A calendar Google would not
 * give us is named, so a wall that stops updating says which one; and
 * `last_sync` moves only when at least one calendar was really read.
 */
export function googleSyncOutcome(
  result: Pick<GoogleEventsSyncResult, "failed">,
  enabledCalendars: string[],
  now: string,
): GoogleSyncStatus {
  const nothingRead = everyCalendarFailed(result, enabledCalendars);
  return {
    ...(nothingRead ? {} : { last_sync: now, needs_reauth: false }),
    // The access token had not expired yet, but the permission behind it is gone.
    ...(nothingRead && result.failed.some((f) => f.reason.includes("invalid_grant")) ? { needs_reauth: true } : {}),
    failed_calendars: result.failed.map((f) => f.name),
    auto_sync_error: result.failed.length > 0
      ? `Could not sync ${result.failed.map((f) => `"${f.name}" (${f.reason})`).join(", ")}`
      : null,
  };
}

/**
 * Write `status` over the setting as it is stored *now*.
 *
 * A sync takes seconds, and the family can tick a calendar or edit a mapping
 * rule while it runs — ticking one is what starts a sync. Writing back the
 * copy read at the start undid that change, and put the expired token's
 * `expiry_date` back after a refresh.
 */
export async function saveGoogleSyncStatus(dbClient: unknown, familyId: string, status: GoogleSyncStatus): Promise<void> {
  const db = dbClient as any;
  const { data, error } = await db
    .from("settings")
    .select("value")
    .eq("family_id", familyId)
    .eq("key", "google_calendar")
    .maybeSingle();
  const stored = jsonObject(data?.value as Json);
  if (error || !stored) {
    // No row: disconnected while the sync ran, so there is no status to keep.
    if (error) console.error(`[google-sync] Could not read the settings of family ${familyId}:`, error.message);
    return;
  }
  const { publicValue } = splitSecrets("google_calendar", { ...stored, ...status });
  await db
    .from("settings")
    .update({ value: publicValue, updated_at: new Date().toISOString() })
    .eq("family_id", familyId)
    .eq("key", "google_calendar");
}
