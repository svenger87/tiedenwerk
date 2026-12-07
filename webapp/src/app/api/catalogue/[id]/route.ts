import { NextRequest, NextResponse } from "next/server";
import { apiError, logApiError } from "@/lib/api-error";
import { createAdminClient } from "@/lib/db/server";
import { familyIdFrom, rowInFamily } from "@/lib/family-scope";
import { familyMatchesSession, requireSession } from "@/lib/require-session";
import { invalidateUsedEntities } from "@/lib/ha/used-entities";
import type { CatalogueItem } from "@/types/database";

export const dynamic = "force-dynamic";

const NAME_MAX = 120;

type CataloguePatchBody = {
  family_id?: string;
  name?: string;
  room?: string | null;
  room_id?: string | null;
  image_url?: string | null;
  position?: number;
  favourite?: boolean;
  all_off?: boolean;
};

/**
 * Rename, re-room, re-image or reorder a catalogue item, make it a favourite
 * or take it off the favourites, or tick a switch into the room's "All off".
 *
 * `kind`, `entity_id`, `builtin_key` and `family_id` are deliberately not
 * accepted here. What a row points at is fixed at creation — a PATCH that
 * could repoint it is how a row ends up in one family pointing at another
 * family's entity.
 *
 * `room_id` is the exception: it names another table's row, so it gets its
 * own membership check below rather than being trusted like a plain column.
 * The legacy free-text `room` is untouched by this — nothing here rewrites
 * or clears it; see RFC-007 §3.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const payload = (await request.json()) as CataloguePatchBody;

  const familyId = familyIdFrom(request, payload);
  if (!familyId) {
    return NextResponse.json({ error: "family_id required" }, { status: 400 });
  }
  if (!familyMatchesSession(auth.session, familyId)) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }

  const update: Partial<
    Pick<
      CatalogueItem,
      "name" | "room" | "room_id" | "image_url" | "position" | "favourite" | "favourite_position" | "all_off"
    >
  > = {};

  if (payload.name !== undefined) {
    const name = typeof payload.name === "string" ? payload.name.trim() : "";
    if (name.length === 0 || name.length > NAME_MAX) {
      return NextResponse.json(
        { error: `name must be 1-${NAME_MAX} characters` },
        { status: 400 },
      );
    }
    update.name = name;
  }
  if (payload.room !== undefined) {
    update.room = typeof payload.room === "string" && payload.room.trim() ? payload.room.trim() : null;
  }
  if (payload.image_url !== undefined) {
    update.image_url =
      typeof payload.image_url === "string" && payload.image_url.trim()
        ? payload.image_url.trim()
        : null;
  }
  if (payload.position !== undefined) {
    if (typeof payload.position !== "number" || !Number.isFinite(payload.position)) {
      return NextResponse.json({ error: "position must be a number" }, { status: 400 });
    }
    update.position = payload.position;
  }
  if (payload.room_id !== undefined && payload.room_id !== null && typeof payload.room_id !== "string") {
    return NextResponse.json({ error: "room_id must be a string or null" }, { status: 400 });
  }
  if (payload.favourite !== undefined) {
    if (typeof payload.favourite !== "boolean") {
      return NextResponse.json({ error: "favourite must be true or false" }, { status: 400 });
    }
    update.favourite = payload.favourite;
  }
  if (payload.all_off !== undefined) {
    if (typeof payload.all_off !== "boolean") {
      return NextResponse.json({ error: "all_off must be true or false" }, { status: 400 });
    }
    update.all_off = payload.all_off;
  }

  // Nothing recognized in the body — including a body that named only
  // fields this route ignores (kind, entity_id, family_id, …). An empty
  // `.update({})` is not a no-op to PostgREST; reject it before it reaches
  // the database rather than let it surface as a 500.
  if (Object.keys(update).length === 0 && payload.room_id === undefined) {
    return NextResponse.json({ error: "no updatable fields provided" }, { status: 400 });
  }

  const db = createAdminClient();
  if (!(await rowInFamily(db, "catalogue_items", id, familyId))) {
    // Same 404 for "not yours" as for "doesn't exist", so ids can't be
    // enumerated by watching the status code.
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  if (update.favourite !== undefined || update.all_off === true) {
    const { data: current, error: readError } = await db
      .from("catalogue_items")
      .select("entity_id, favourite_position")
      .eq("id", id)
      .eq("family_id", familyId)
      .single();
    if (readError || !current) {
      await logApiError("catalogue/[id] PATCH read", readError);
      return apiError("could not save the catalogue item", "internal_error");
    }

    // Lights are always in "All off"; the tick is for switches only, because
    // a switch can be the fridge. Anything else ticked would be a promise the
    // room screen does not keep.
    if (update.all_off === true && !current.entity_id?.startsWith("switch.")) {
      return NextResponse.json({ error: "all_off is only for switches" }, { status: 400 });
    }

    if (update.favourite === false) {
      update.favourite_position = null;
    } else if (update.favourite === true && current.favourite_position === null) {
      // A new favourite goes to the end of the family's list; one that
      // already is a favourite keeps its place. Read then write: two screens
      // favouriting at the same moment can both get the same place. Both
      // still show, and the next reorder (which rewrites the whole list)
      // gives every favourite its own place again.
      const { data: last, error: lastError } = await db
        .from("catalogue_items")
        .select("favourite_position")
        .eq("family_id", familyId)
        .not("favourite_position", "is", null)
        .order("favourite_position", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (lastError) {
        await logApiError("catalogue/[id] PATCH favourite", lastError);
        return apiError("could not save the catalogue item", "internal_error");
      }
      update.favourite_position = (last?.favourite_position ?? -1) + 1;
    }
  }

  if (payload.room_id !== undefined) {
    if (payload.room_id === null) {
      update.room_id = null;
    } else if (!(await rowInFamily(db, "rooms", payload.room_id, familyId))) {
      // A room id from another family (or one that doesn't exist, or isn't
      // even a UUID) gets the same 404 as an unowned catalogue item —
      // confirming it's real by answering differently is the mistake.
      return NextResponse.json({ error: "not found" }, { status: 404 });
    } else {
      update.room_id = payload.room_id;
    }
  }

  const { data: item, error } = await db
    .from("catalogue_items")
    .update(update)
    .eq("id", id)
    .eq("family_id", familyId)
    .select()
    .single();

  if (error) {
    await logApiError("catalogue/[id] PATCH", error);
    return apiError("could not save the catalogue item", "internal_error");
  }
  return NextResponse.json({ item });
}

/** Remove a catalogue item. Nothing cascades from it. */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const familyId = familyIdFrom(request);
  if (!familyId) {
    return NextResponse.json({ error: "family_id required" }, { status: 400 });
  }
  if (!familyMatchesSession(auth.session, familyId)) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }

  const db = createAdminClient();
  if (!(await rowInFamily(db, "catalogue_items", id, familyId))) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const { error } = await db
    .from("catalogue_items")
    .delete()
    .eq("id", id)
    .eq("family_id", familyId);

  if (error) {
    await logApiError("catalogue/[id] DELETE", error);
    return apiError("could not delete the catalogue item", "internal_error");
  }
  invalidateUsedEntities(familyId);
  return NextResponse.json({ ok: true });
}
