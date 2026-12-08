/**
 * Home Assistant's areas, for the room import (Settings → Things in your
 * house → "Fill in rooms from Home Assistant").
 *
 * Areas, devices and entities are three registries on the WebSocket API
 * (`config/area_registry/list`, `config/device_registry/list`,
 * `config/entity_registry/list`); an entity is in the area it names itself,
 * otherwise in its device's. `proposeRoomImport` reads all three and says
 * which rooms the import would use and which catalogue rows would move into
 * them. It changes nothing: the household sees the proposal and confirms
 * (app/api/catalogue/import-rooms).
 *
 * Server-only: the token is read from the family's settings and goes nowhere
 * but Home Assistant. Not cached — the import is a one-off. A failure says
 * which kind it was (`proposalFailure`) and never carries Home Assistant's
 * own words, nor the database's: only the error's class is logged.
 */

import { createAdminClient } from "@/lib/db/server";
import { getMergedSettingOrThrow } from "@/lib/integration-secrets";
import { homeAssistantBase } from "@/lib/integration-energy";
import { haWebSocketCommands } from "@/lib/ha-websocket";
import type { HomeAssistantSettings } from "@/types/home-assistant";

export const AREA_REGISTRY_TIMEOUT_MS = 10_000;
/** rooms.name's CHECK: 1-80 characters. */
export const ROOM_NAME_MAX = 80;

export type AreaCommand = "config/area_registry/list" | "config/device_registry/list" | "config/entity_registry/list";

export type RegistryConnection = () => Promise<{ base: URL; token: string } | null>;
/** One registry list, answered as Home Assistant sends it. */
export type RegistryFetch = (base: URL, token: string, type: AreaCommand) => Promise<unknown>;

export interface ProposedRoom {
  areaId: string;
  name: string;
  /** Set when the family already has a room of this name (trimmed, any case). */
  existingRoomId?: string;
  assign: Array<{ catalogueItemId: string; title: string }>;
}

export interface RoomImportProposal {
  rooms: ProposedRoom[];
  /** Areas listed with nothing to move into them yet. */
  unassignedAreas: number;
}

export interface ProposeDeps {
  connect?: RegistryConnection;
  fetchRegistry?: RegistryFetch;
  /** The family's HA catalogue rows that have no room. */
  loadItems?: (familyId: string) => Promise<Array<{ id: string; name: string; entity_id: string | null }>>;
  loadRooms?: (familyId: string) => Promise<Array<{ id: string; name: string }>>;
}

export class HaNotConnectedError extends Error {
  constructor() {
    super("Home Assistant is not connected");
    this.name = "HaNotConnectedError";
  }
}

export class HaUnreachableError extends Error {
  constructor() {
    super("Home Assistant could not be read");
    this.name = "HaUnreachableError";
  }
}

/** Our own database (the settings, the catalogue or the rooms) could not be read. */
export class RoomImportReadError extends Error {
  constructor() {
    super("the family's rooms and devices could not be read");
    this.name = "RoomImportReadError";
  }
}

/** The proposal route's answer for a failure: each kind its own code. */
export function proposalFailure(err: unknown): { status: number; error: string } {
  if (err instanceof HaNotConnectedError) return { status: 409, error: "ha_not_connected" };
  if (err instanceof HaUnreachableError) return { status: 502, error: "ha_unreachable" };
  return { status: 500, error: "import_failed" };
}

const errorClass = (err: unknown) => (err instanceof Error ? err.name : "error");

/** A room name as it is stored: trimmed, every run of whitespace one space. */
export function tidyRoomName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/**
 * How the import tells two room names apart: tidied (`tidyRoomName`) and in
 * lower case, so "Living  Room" and "living room" are one room. Stricter than
 * the rooms table's unique index (`lower(trim(name))`), which would let the
 * import create the second.
 */
export function roomKey(name: string): string {
  return tidyRoomName(name).toLowerCase();
}

const asList = (list: unknown): Record<string, unknown>[] => {
  if (!Array.isArray(list)) throw new Error("a registry is not a list");
  return list.filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null);
};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

/** area id → name, in Home Assistant's order; nameless or overlong areas are dropped. */
export function parseAreas(list: unknown): Array<{ areaId: string; name: string }> {
  const out: Array<{ areaId: string; name: string }> = [];
  for (const e of asList(list)) {
    const areaId = str(e.area_id);
    const name = str(e.name)?.trim();
    if (areaId && name && name.length <= ROOM_NAME_MAX) out.push({ areaId, name });
  }
  return out;
}

/** device id → area id, for devices that have one. */
export function parseDeviceAreas(list: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of asList(list)) {
    const id = str(e.id);
    const area = str(e.area_id);
    if (id && area) out.set(id, area);
  }
  return out;
}

/** entity id (lower case) → its own area, else its device's. */
export function parseEntityAreas(list: unknown, deviceAreas: Map<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of asList(list)) {
    const entityId = str(e.entity_id);
    if (!entityId) continue;
    const device = str(e.device_id);
    const area = str(e.area_id) ?? (device ? deviceAreas.get(device) : undefined);
    if (area) out.set(entityId.trim().toLowerCase(), area);
  }
  return out;
}

async function settingsConnection(familyId: string): Promise<{ base: URL; token: string } | null> {
  // A settings read that failed is not "not connected".
  const settings = await getMergedSettingOrThrow<HomeAssistantSettings>(familyId, "home_assistant").catch((err: unknown) => {
    console.error("[catalogue] import-rooms: settings could not be read", errorClass(err));
    throw new RoomImportReadError();
  });
  const token = settings?.access_token;
  if (!settings || typeof settings.url !== "string" || typeof token !== "string" || token === "") return null;
  const base = homeAssistantBase(settings.url);
  return base ? { base, token } : null;
}

/** The three registries over one socket (one handshake, not three), keyed by command. */
async function websocketRegistries(base: URL, token: string, types: readonly AreaCommand[]): Promise<RegistryFetch> {
  const results = await haWebSocketCommands(base.toString(), token, types.map((type) => ({ type })), AREA_REGISTRY_TIMEOUT_MS);
  const byType = new Map(types.map((type, i) => [type, results[i]]));
  return async (_base, _token, type) => byType.get(type);
}

async function defaultItems(familyId: string) {
  const { data, error } = await createAdminClient()
    .from("catalogue_items")
    .select("id, name, entity_id")
    .eq("family_id", familyId)
    .eq("kind", "ha_entity")
    .is("room_id", null);
  if (error) throw new Error("catalogue could not be read");
  return (data ?? []) as Array<{ id: string; name: string; entity_id: string | null }>;
}

async function defaultRooms(familyId: string) {
  const { data, error } = await createAdminClient().from("rooms").select("id, name").eq("family_id", familyId);
  if (error) throw new Error("rooms could not be read");
  return (data ?? []) as Array<{ id: string; name: string }>;
}

/**
 * What the import would do. Throws HaNotConnectedError when the family has no
 * usable Home Assistant, HaUnreachableError when it does not answer or sends
 * something that is not a registry, RoomImportReadError when our own
 * database could not be read.
 */
export async function proposeRoomImport(familyId: string, deps: ProposeDeps = {}): Promise<RoomImportProposal> {
  const connection = await (deps.connect ?? (() => settingsConnection(familyId)))();
  if (!connection) throw new HaNotConnectedError();

  let areas: Array<{ areaId: string; name: string }>;
  let entityAreas: Map<string, string>;
  try {
    const fetchRegistry =
      deps.fetchRegistry ??
      (await websocketRegistries(connection.base, connection.token, [
        "config/area_registry/list",
        "config/device_registry/list",
        "config/entity_registry/list",
      ]));
    const [areaList, deviceList, entityList] = await Promise.all([
      fetchRegistry(connection.base, connection.token, "config/area_registry/list"),
      fetchRegistry(connection.base, connection.token, "config/device_registry/list"),
      fetchRegistry(connection.base, connection.token, "config/entity_registry/list"),
    ]);
    areas = parseAreas(areaList);
    entityAreas = parseEntityAreas(entityList, parseDeviceAreas(deviceList));
  } catch (err) {
    // The class only: the message may be Home Assistant's own words.
    console.error("[catalogue] import-rooms: Home Assistant could not be read", errorClass(err));
    throw new HaUnreachableError();
  }

  let items: Array<{ id: string; name: string; entity_id: string | null }>;
  let rooms: Array<{ id: string; name: string }>;
  try {
    [items, rooms] = await Promise.all([
      (deps.loadItems ?? defaultItems)(familyId),
      (deps.loadRooms ?? defaultRooms)(familyId),
    ]);
  } catch (err) {
    // Our own database, not Home Assistant: not ha_unreachable.
    console.error("[catalogue] import-rooms: catalogue or rooms could not be read", errorClass(err));
    throw new RoomImportReadError();
  }
  const roomByKey = new Map(rooms.map((r) => [roomKey(r.name), r.id]));
  const byArea = new Map<string, Array<{ catalogueItemId: string; title: string }>>();
  for (const item of items) {
    const area = item.entity_id ? entityAreas.get(item.entity_id.trim().toLowerCase()) : undefined;
    if (!area) continue;
    const list = byArea.get(area) ?? [];
    list.push({ catalogueItemId: item.id, title: item.name });
    byArea.set(area, list);
  }

  const proposed: ProposedRoom[] = areas.map(({ areaId, name }) => {
    const existingRoomId = roomByKey.get(roomKey(name));
    return { areaId, name, ...(existingRoomId ? { existingRoomId } : {}), assign: byArea.get(areaId) ?? [] };
  });
  return { rooms: proposed, unassignedAreas: proposed.filter((r) => r.assign.length === 0).length };
}
