import { NextRequest, NextResponse } from "next/server";
import { apiError, logApiError } from "@/lib/api-error";
import { createAdminClient } from "@/lib/db/server";
import { familyIdFrom } from "@/lib/family-scope";
import { familyMatchesSession, requireSession } from "@/lib/require-session";

export const dynamic = "force-dynamic";

const LISTS = ["devices", "favourites"] as const;
type List = (typeof LISTS)[number];

/** More rows than any household catalogues; a bound on what one request may name. */
const IDS_MAX = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ReorderBody = { family_id?: string; list?: unknown; ids?: unknown };

/**
 * Put the family's devices, or its favourites, in a new order.
 *
 * Body `{ list: "devices" | "favourites", ids }`: each id's `position` (or
 * `favourite_position`) becomes its index in `ids`. One statement in the
 * database (`catalogue_reorder`, migrations/124_catalogue_favourites.sql), so
 * the list is rewritten whole or not at all. The list must be complete:
 * every favourite of the family, or every device of one room (devices with
 * no room are one group). The whole request is refused with 400 when any id
 * is not one of this family's rows, a favourite is missing or a row is not
 * one, or the devices span two rooms or leave one of the room's out; another
 * family's id gets the same answer as an unknown one.
 */
export async function POST(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  let payload: ReorderBody;
  try {
    payload = (await request.json()) as ReorderBody;
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  const familyId = familyIdFrom(request, payload);
  if (!familyId) {
    return NextResponse.json({ error: "family_id required" }, { status: 400 });
  }
  if (!familyMatchesSession(auth.session, familyId)) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }

  if (!LISTS.includes(payload.list as List)) {
    return NextResponse.json({ error: "list must be devices or favourites" }, { status: 400 });
  }
  const list = payload.list as List;

  const ids = payload.ids;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > IDS_MAX ||
    !ids.every((id): id is string => typeof id === "string" && UUID.test(id))
  ) {
    return NextResponse.json({ error: `ids must be 1-${IDS_MAX} row ids` }, { status: 400 });
  }
  if (new Set(ids.map((id) => id.toLowerCase())).size !== ids.length) {
    return NextResponse.json({ error: "ids must not repeat" }, { status: 400 });
  }

  const db = createAdminClient();
  const { data, error } = await db.rpc("catalogue_reorder", {
    p_family_id: familyId,
    p_list: list,
    p_ids: ids,
  });

  if (error) {
    // 22023: an id that is not the family's (or not a favourite). The
    // function refused the whole list; nothing was written.
    if ((error as { code?: string }).code === "22023") {
      return NextResponse.json({ error: "ids must all be in the family's list" }, { status: 400 });
    }
    await logApiError("catalogue/reorder POST", error);
    return apiError("could not reorder the catalogue", "internal_error");
  }
  return NextResponse.json({ updated: data ?? 0 });
}
