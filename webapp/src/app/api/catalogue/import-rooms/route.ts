import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/db/server";
import { familyIdFrom } from "@/lib/family-scope";
import { familyMatchesSession, requireSession } from "@/lib/require-session";
import {
  HaNotConnectedError,
  ROOM_NAME_MAX,
  proposeRoomImport,
  roomKey,
} from "@/lib/ha/area-registry";

export const dynamic = "force-dynamic";

const MAX_ROOMS = 200;
const MAX_ASSIGN = 2000;

type RoomChoice = { areaId?: unknown; name?: unknown; include?: unknown; assign?: unknown };
type ImportBody = { family_id?: string; rooms?: unknown };

/** The family from the session, or the response that refuses. */
async function scoped(request: NextRequest, payload?: ImportBody) {
  const auth = await requireSession(request);
  if (!auth.ok) return { response: auth.response };
  const familyId = familyIdFrom(request, payload);
  if (!familyId) return { response: NextResponse.json({ error: "family_id required" }, { status: 400 }) };
  if (!familyMatchesSession(auth.session, familyId)) {
    return { response: NextResponse.json({ error: "not authenticated" }, { status: 401 }) };
  }
  return { familyId };
}

/**
 * What importing Home Assistant's areas would do: each area, whether the family
 * already has a room of that name, and the catalogue rows without a room that
 * would move into it. Nothing is written (RFC-006 §3.3, with a confirm step).
 */
export async function GET(request: NextRequest) {
  const s = await scoped(request);
  if (s.response) return s.response;
  try {
    return NextResponse.json(await proposeRoomImport(s.familyId));
  } catch (err) {
    if (err instanceof HaNotConnectedError) return NextResponse.json({ error: "ha_not_connected" }, { status: 409 });
    return NextResponse.json({ error: "ha_unreachable" }, { status: 502 });
  }
}

/**
 * Apply what the household confirmed: find-or-create each included room, then
 * give it the listed catalogue rows. A room is matched by trimmed,
 * case-insensitive name and never renamed. A row that has a room by now, or is
 * not this family's, is skipped, never moved. Writes `room_id`, never the
 * legacy free-text `room`.
 */
export async function POST(request: NextRequest) {
  const payload = (await request.json().catch(() => ({}))) as ImportBody;
  const s = await scoped(request, payload);
  if (s.response) return s.response;
  const familyId: string = s.familyId;

  if (!Array.isArray(payload.rooms) || payload.rooms.length > MAX_ROOMS) {
    return NextResponse.json({ error: "rooms must be a list" }, { status: 400 });
  }
  const choices: Array<{ name: string; assign: string[] }> = [];
  for (const raw of payload.rooms as RoomChoice[]) {
    if (typeof raw !== "object" || raw === null || typeof raw.include !== "boolean") {
      return NextResponse.json({ error: "invalid room" }, { status: 400 });
    }
    if (!raw.include) continue;
    const name = typeof raw.name === "string" ? raw.name.trim().replace(/\s+/g, " ") : "";
    if (name.length < 1 || name.length > ROOM_NAME_MAX) {
      return NextResponse.json({ error: `room names are 1-${ROOM_NAME_MAX} characters` }, { status: 400 });
    }
    const assign = raw.assign;
    if (!Array.isArray(assign) || assign.length > MAX_ASSIGN || !assign.every((id) => typeof id === "string")) {
      return NextResponse.json({ error: "invalid assign" }, { status: 400 });
    }
    choices.push({ name, assign: assign as string[] });
  }

  const db = createAdminClient();
  const { data: existing, error: roomsError } = await db
    .from("rooms")
    .select("id, name, position")
    .eq("family_id", familyId);
  if (roomsError) {
    console.error("[catalogue] import-rooms: rooms list error:", roomsError);
    return NextResponse.json({ error: "import_failed" }, { status: 500 });
  }
  const roomByKey = new Map<string, string>();
  let nextPosition = 0;
  for (const room of existing ?? []) {
    roomByKey.set(roomKey(room.name), room.id);
    nextPosition = Math.max(nextPosition, room.position + 1);
  }

  /**
   * The duplicate is left to the unique index on (family_id,
   * lower(trim(name))), as /api/rooms does: a pre-check has a race two writers
   * can both pass. A 23505 means somebody created the same room a moment ago,
   * so read theirs and use it.
   */
  async function findOrCreateRoom(name: string): Promise<{ id: string; created: boolean } | null> {
    const key = roomKey(name);
    const known = roomByKey.get(key);
    if (known) return { id: known, created: false };

    const { data: created, error: insertError } = await db
      .from("rooms")
      .insert({ family_id: familyId, name, position: nextPosition })
      .select("id")
      .single();
    if (!insertError && created) {
      nextPosition += 1;
      roomByKey.set(key, created.id);
      return { id: created.id, created: true };
    }
    if ((insertError as { code?: string } | null)?.code !== "23505") {
      console.error("[catalogue] import-rooms: room insert error:", insertError);
      return null;
    }
    const { data: raced } = await db.from("rooms").select("id, name").eq("family_id", familyId);
    const match = (raced ?? []).find((room) => roomKey(room.name) === key);
    if (!match) return null;
    roomByKey.set(key, match.id);
    return { id: match.id, created: false };
  }

  let createdRooms = 0;
  let assigned = 0;
  let skipped = 0;
  for (const choice of choices) {
    const room = await findOrCreateRoom(choice.name);
    if (!room) {
      return NextResponse.json({ error: "import_failed", createdRooms, assigned }, { status: 500 });
    }
    if (room.created) createdRooms += 1;
    if (choice.assign.length === 0) continue;

    // The family and "no room yet" are checked again on the write itself: what
    // the dialog showed may be minutes old, and the ids come from a client.
    const { data: moved, error: updateError } = await db
      .from("catalogue_items")
      .update({ room_id: room.id })
      .eq("family_id", familyId)
      .eq("kind", "ha_entity")
      .in("id", choice.assign)
      .is("room_id", null)
      .select("id");
    if (updateError) {
      console.error("[catalogue] import-rooms: update error:", updateError);
      return NextResponse.json({ error: "import_failed", createdRooms, assigned }, { status: 500 });
    }
    assigned += moved?.length ?? 0;
    skipped += choice.assign.length - (moved?.length ?? 0);
  }

  return NextResponse.json({ createdRooms, assigned, skipped });
}
