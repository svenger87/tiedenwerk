import { NextRequest, NextResponse } from "next/server";
import { apiError, logApiError } from "@/lib/api-error";
import { createAdminClient } from "@/lib/db/server";
import { familyIdFrom, rowInFamily } from "@/lib/family-scope";
import { familyMatchesSession, requireSession } from "@/lib/require-session";
import { invalidateUsedEntities } from "@/lib/ha/used-entities";
import { invalidateFamilyEntityDevices } from "@/lib/vehicles/device-registry";
import { requireSettingsUnlock } from "@/lib/settings-pin";
import { vehicleGuardChanges, vehicleHoldsGuard } from "@/plugins/vehicles/config";
import type { VehicleUpdate } from "@/types/database";

export const dynamic = "force-dynamic";

/** The vendors `vehicles.vendor`'s CHECK allows (migration 046); POST checks the same. */
const VENDORS: ReadonlySet<unknown> = new Set(["tesla", "generic-ev"]);

/** The car's stored config and vendor, read in the family; `ok: false` when it could not be read (logged). */
async function storedConfig(
  db: ReturnType<typeof createAdminClient>,
  id: string,
  familyId: string,
): Promise<{ ok: true; config: unknown; vendor: unknown } | { ok: false }> {
  const { data, error } = await db
    .from("vehicles")
    .select("config, vendor")
    .eq("id", id)
    .eq("family_id", familyId)
    .maybeSingle();
  if (error) {
    await logApiError("vehicles/[id] config read", error);
    return { ok: false };
  }
  const row = data as { config?: unknown; vendor?: unknown } | null;
  return { ok: true, config: row?.config ?? null, vendor: row?.vendor ?? null };
}

// GET /api/vehicles/[id]
export async function GET(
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
  const db = createAdminClient();

  const { data, error } = await db
    .from("vehicles")
    .select("*")
    .eq("id", id)
    .eq("family_id", familyId)
    .maybeSingle();

  if (error) {
    await logApiError("vehicles/[id] GET", error);
    return apiError("could not load the vehicle", "internal_error");
  }
  if (!data) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  return NextResponse.json({ vehicle: data });
}

// PATCH /api/vehicles/[id]  body: Partial<VehicleUpdate>
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const body = (await request.json()) as Partial<VehicleUpdate>;

  // Strip fields the caller can't change (id, family_id, created_at).
  const update: VehicleUpdate = {};
  if (body.vendor !== undefined) update.vendor = body.vendor;
  if (body.nickname !== undefined) update.nickname = body.nickname;
  if (body.color !== undefined) update.color = body.color;
  if (body.config !== undefined) update.config = body.config;
  if (body.position !== undefined) update.position = body.position;
  if (body.image_url !== undefined) update.image_url = body.image_url;

  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  const familyId = familyIdFrom(request, body);
  if (!familyId) {
    return NextResponse.json({ error: "family_id required" }, { status: 400 });
  }

  if (!familyMatchesSession(auth.session, familyId)) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }

  const db = createAdminClient();
  if (!(await rowInFamily(db, "vehicles", id, familyId))) {
    // Same 404 for "not yours" as for "doesn't exist", so ids can't be
    // enumerated by watching the status code.
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  // Whether the family's screens and the assistant may unlock the car, run
  // its climate or start charging (`allow_control`) is a parent's setting,
  // and so is which of its entities the server guards while that is off
  // (`guardedEntityIds`), and which entities say which device is the car
  // (`vehicleDeviceIds`, a battery sensor among them): removing or
  // repointing either would take the car out of the guard as surely as
  // switching control on. Each change needs the settings PIN, as
  // /api/settings does. Absent `allow_control` counts as off. Every other
  // config change (a temperature, the location, a display setting, the
  // price) goes through as before.
  //
  // The vendor is a parent's setting as well: which of the car's devices the
  // guard counts follows from its entities, but the vendor names the kind of
  // car, and only the two the column allows are accepted (as on POST).
  if (body.vendor !== undefined && !VENDORS.has(body.vendor)) {
    return NextResponse.json({ error: "unknown vendor" }, { status: 400 });
  }
  if (update.config !== undefined || update.vendor !== undefined) {
    const stored = await storedConfig(db, id, familyId);
    if (!stored.ok) return apiError("could not save the vehicle", "internal_error");
    const vendorChanges = update.vendor !== undefined && update.vendor !== stored.vendor;
    if (vendorChanges || (update.config !== undefined && vehicleGuardChanges(stored.config, update.config))) {
      const locked = await requireSettingsUnlock(auth.session);
      if (locked) return locked;
    }
  }

  const { data, error } = await db
    .from("vehicles")
    .update(update)
    .eq("id", id)
    .eq("family_id", familyId)
    .select()
    .single();

  if (error) {
    await logApiError("vehicles/[id] PATCH", error);
    return apiError("could not save the vehicle", "internal_error");
  }
  invalidateUsedEntities(familyId);
  invalidateFamilyEntityDevices(familyId);
  return NextResponse.json({ vehicle: data });
}

// DELETE /api/vehicles/[id]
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
  const db = createAdminClient();

  // A car the server guards entities or a device for (`vehicleHoldsGuard`)
  // takes its guard with it when it goes: deleting it needs the settings PIN,
  // as changing what it guards does.
  const stored = await storedConfig(db, id, familyId);
  if (!stored.ok) return apiError("could not delete the vehicle", "internal_error");
  if (vehicleHoldsGuard(stored.config)) {
    const locked = await requireSettingsUnlock(auth.session);
    if (locked) return locked;
  }

  const { error } = await db
    .from("vehicles")
    .delete()
    .eq("id", id)
    .eq("family_id", familyId);

  if (error) {
    await logApiError("vehicles/[id] DELETE", error);
    return apiError("could not delete the vehicle", "internal_error");
  }
  invalidateUsedEntities(familyId);
  invalidateFamilyEntityDevices(familyId);
  return NextResponse.json({ ok: true });
}
