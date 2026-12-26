import { NextRequest, NextResponse } from "next/server";
import { validAllowanceCents } from "@/lib/pocket-money/amount-input";
import { apiError, logApiError } from "@/lib/api-error";
import { createAdminClient } from "@/lib/db/server";
import type { PocketMoneyAccountUpdate } from "@/types/database";
import { familyIdFrom } from "@/lib/family-scope";
import { familyMatchesSession, requireSession } from "@/lib/require-session";
import { requireSettingsUnlock } from "@/lib/settings-pin";

export const dynamic = "force-dynamic";

/**
 * The money settings, every one a parent's: allowance, interest, currency.
 * The PIN check is per-field so that a body naming none of them -- nothing
 * left to write -- answers 400, not 403.
 */
const PIN_PROTECTED_FIELDS = [
  "currency",
  "apr_bps",
  "weekly_allowance_cents",
  "allowance_day_of_week",
  "allowance_interval_days",
  "allowance_month_day",
  "max_balance_eligible_cents",
  "interest_committed_day_of_week",
] as const;

// GET /api/pocket-money/accounts/[id]
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  // RLS is off, so this filter is the whole boundary — see lib/family-scope.
  const familyId = familyIdFrom(request);
  if (!familyId) {
    return NextResponse.json({ error: "family_id required" }, { status: 400 });
  }

  if (!familyMatchesSession(auth.session, familyId)) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }
  const db = createAdminClient();

  const { data, error } = await db
    .from("pocket_money_accounts")
    .select("*")
    .eq("id", id)
    .eq("family_id", familyId)
    .maybeSingle();

  if (error) {
    await logApiError("pocket-money/accounts/[id] GET", error);
    return apiError("could not load the pocket-money account", "internal_error");
  }
  if (!data) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ account: data });
}

// PATCH /api/pocket-money/accounts/[id]  body: Partial<PocketMoneyAccountUpdate>
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  // A body that is not JSON, or is JSON but not an object (null, a number,
  // an array), is the caller's mistake: 400, not the 500 a throw from
  // request.json() or a property read on null used to give.
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return NextResponse.json({ error: "body must be an object" }, { status: 400 });
  }
  const body = parsed as Partial<PocketMoneyAccountUpdate> & { family_id?: string };

  const familyId = familyIdFrom(request, body);
  if (!familyId) {
    return NextResponse.json({ error: "family_id required" }, { status: 400 });
  }

  if (!familyMatchesSession(auth.session, familyId)) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }

  // Whole cents from 0 (no allowance) to the cap: a fraction, a negative or a
  // huge number used to be stored as sent and paid out by the allowance run.
  if (body.weekly_allowance_cents !== undefined && !validAllowanceCents(body.weekly_allowance_cents)) {
    return NextResponse.json({ error: "weekly_allowance_cents must be whole cents from 0 to 99999999" }, { status: 400 });
  }

  if (
    body.allowance_month_day !== undefined && body.allowance_month_day !== null &&
    !(Number.isInteger(body.allowance_month_day) && body.allowance_month_day >= 1 && body.allowance_month_day <= 31)
  ) {
    return NextResponse.json({ error: "allowance_month_day must be a day from 1 to 31, or null" }, { status: 400 });
  }

  if (PIN_PROTECTED_FIELDS.some((field) => body[field] !== undefined)) {
    const locked = await requireSettingsUnlock(auth.session);
    if (locked) return locked;
  }

  // Whitelist editable fields. balance_cents, lifetime_saved_cents,
  // pending_interest_cents etc. are driven by transactions/cron — not settable here.
  const update: PocketMoneyAccountUpdate = {};
  if (body.currency !== undefined) update.currency = body.currency;
  if (body.apr_bps !== undefined) update.apr_bps = body.apr_bps;
  if (body.weekly_allowance_cents !== undefined) update.weekly_allowance_cents = body.weekly_allowance_cents;
  if (body.allowance_day_of_week !== undefined) update.allowance_day_of_week = body.allowance_day_of_week;
  if (body.allowance_interval_days !== undefined) update.allowance_interval_days = body.allowance_interval_days;
  if (body.allowance_month_day !== undefined) update.allowance_month_day = body.allowance_month_day;
  if (body.max_balance_eligible_cents !== undefined) update.max_balance_eligible_cents = body.max_balance_eligible_cents;
  if (body.interest_committed_day_of_week !== undefined) update.interest_committed_day_of_week = body.interest_committed_day_of_week;
  if (Object.keys(update).length === 0) {
    return NextResponse.json({ error: "no updatable fields provided" }, { status: 400 });
  }

  const db = createAdminClient();
  const { data, error } = await db
    .from("pocket_money_accounts")
    .update(update)
    .eq("id", id)
    .eq("family_id", familyId)
    .select()
    .maybeSingle();

  if (error) {
    await logApiError("pocket-money/accounts/[id] PATCH", error);
    return apiError("could not save the pocket-money account", "internal_error");
  }
  if (!data) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ account: data });
}

// DELETE /api/pocket-money/accounts/[id]
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  const familyId = familyIdFrom(request);
  if (!familyId) {
    return NextResponse.json({ error: "family_id required" }, { status: 400 });
  }

  if (!familyMatchesSession(auth.session, familyId)) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }

  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;

  const db = createAdminClient();

  const { error } = await db
    .from("pocket_money_accounts")
    .delete()
    .eq("id", id)
    .eq("family_id", familyId);

  if (error) {
    await logApiError("pocket-money/accounts/[id] DELETE", error);
    return apiError("could not delete the pocket-money account", "internal_error");
  }
  return NextResponse.json({ ok: true });
}
