import { NextRequest, NextResponse } from "next/server";
import { google } from "@/lib/google-apis";
import { resolveGoogleClient } from "@/lib/api-keys";
import { createAdminClient } from "@/lib/db/server";
import { familyMatchesSession, requireSession } from "@/lib/require-session";
import type { PersonMappingRule } from "@/lib/calendar-person-matcher";
import { getMergedSetting, upsertSecrets } from "@/lib/integration-secrets";
import { reconcileGoogleCalendars } from "@/lib/google-calendar-reconcile";
import { syncGoogleCalendarEvents } from "@/lib/google-calendar-sync";
import { everyCalendarFailed, googleSyncOutcome, saveGoogleSyncStatus } from "@/lib/google-sync-status";


interface GoogleCalendarSettings {
  access_token: string;
  refresh_token?: string;
  expiry_date?: number;
  email?: string;
  enabled_calendars?: string[];
  mapping_rules?: PersonMappingRule[];
  last_sync?: string;
  auto_sync_error?: string | null;
  needs_reauth?: boolean;
}

// invalid_grant = dead refresh token (revoked / expired consent) → the user
// must reconnect. Distinct from a transient refresh blip.
function isInvalidGrant(e: unknown): boolean {
  const err = e as { response?: { data?: { error?: string } }; message?: string };
  return err?.response?.data?.error === "invalid_grant" || (err?.message?.includes("invalid_grant") ?? false);
}

async function getOAuth2Client(familyId: string) {
  const db = createAdminClient();

  const credentials = await getMergedSetting<GoogleCalendarSettings>(familyId, "google_calendar");
  if (!credentials?.access_token) {
    return null;
  }

  const client = await resolveGoogleClient(familyId);
  const oauth2Client = new google.auth.OAuth2(
    // The family's own OAuth client from Settings, else the server's
    // (lib/api-keys.ts); none at all behaves as before, until a refresh.
    client?.clientId,
    client?.clientSecret,
  );

  oauth2Client.setCredentials({
    access_token: credentials.access_token,
    refresh_token: credentials.refresh_token,
    expiry_date: credentials.expiry_date,
  });

  // Token refresh
  if (credentials.expiry_date && Date.now() >= credentials.expiry_date - 60000) {
    try {
      const { credentials: newTokens } = await oauth2Client.refreshAccessToken();

      await upsertSecrets(familyId, "google_calendar", {
        access_token: newTokens.access_token,
        ...(newTokens.refresh_token ? { refresh_token: newTokens.refresh_token } : {}),
      });

      await saveGoogleSyncStatus(db, familyId, { expiry_date: newTokens.expiry_date, needs_reauth: false });

      oauth2Client.setCredentials(newTokens);
    } catch (refreshError) {
      console.error("Token refresh failed:", refreshError);
      if (isInvalidGrant(refreshError)) {
        await saveGoogleSyncStatus(db, familyId, { needs_reauth: true });
      }
      return null;
    }
  }

  return { oauth2Client, settings: credentials, db };
}

// Every verb here reaches a family's connected Google account with the
// refresh token stored for it, so the family named in the request decides
// whose calendar gets read, written or deleted. It was decided by the caller.

// POST: Sync events from Google Calendar to local database
export async function POST(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  const body = await request.json();
  const { family_id } = body;

  if (!family_id) {
    return NextResponse.json(
      { error: "family_id is required" },
      { status: 400 }
    );
  }

  if (!familyMatchesSession(auth.session, family_id)) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }

  const result = await getOAuth2Client(family_id);

  if (!result) {
    return NextResponse.json(
      { error: "Google Calendar not connected" },
      { status: 401 }
    );
  }

  const { oauth2Client, settings, db } = result;
  const enabledCalendars = settings.enabled_calendars || [];
  const mappingRules = settings.mapping_rules || [];

  // Before anything else, and before the early return below: a family that
  // unticked its last calendar is exactly the one with events to remove.
  let reconciled;
  try {
    reconciled = await reconcileGoogleCalendars(db, family_id, settings.enabled_calendars);
  } catch (reconcileError) {
    console.error("Error reconciling Google calendars:", reconcileError);
    return NextResponse.json({ error: "Sync failed" }, { status: 500 });
  }

  if (enabledCalendars.length === 0) {
    // Nothing ticked, so nothing to report as failed (a setting from before
    // unticking cleared it, say). Written only when there is something to clear.
    if (settings.auto_sync_error) await saveGoogleSyncStatus(db, family_id, { failed_calendars: [], auto_sync_error: null });
    return NextResponse.json({
      synced: 0,
      created: 0,
      updated: 0,
      deleted: reconciled.deletedEvents,
      message: "No calendars enabled",
    });
  }

  try {
    const calendar = google.calendar({ version: "v3", auth: oauth2Client });

    // The scheduled sync's own code (lib/google-calendar-sync.ts): every
    // page, events deleted in Google removed here too, cancelled events
    // looked up in this calendar only. This route used to carry a copy that
    // had fallen behind on all three.
    const result = await syncGoogleCalendarEvents({
      db,
      calendar,
      familyId: family_id,
      enabledCalendars,
      mappingRules,
      logTag: "google-sync",
    });

    await saveGoogleSyncStatus(db, family_id, googleSyncOutcome(result, enabledCalendars, new Date().toISOString()));

    const failedCalendars = result.failed.map((f) => f.name);
    if (everyCalendarFailed(result, enabledCalendars)) {
      return NextResponse.json({ error: "Sync failed", failed_calendars: failedCalendars }, { status: 502 });
    }

    return NextResponse.json({
      synced: result.synced,
      created: result.created,
      updated: result.updated,
      deleted: reconciled.deletedEvents + result.deleted,
      failed_calendars: failedCalendars,
      message: failedCalendars.length > 0 ? "Some calendars could not be synced" : "Sync completed successfully",
    });
  } catch (err) {
    console.error("Sync error:", err);
    return NextResponse.json(
      { error: "Sync failed" },
      { status: 500 }
    );
  }
}
