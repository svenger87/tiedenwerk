/**
 * Which Home Assistant device each entity belongs to, for the car guard
 * (lib/vehicles/control-guard.ts).
 *
 * A car's config names a handful of its entities; its integration puts many
 * more on the car's device — horn, sentry mode, charge-port door, seat
 * heaters, defrost, a firmware `update`. While the car's control is off the
 * guard refuses every entity of the car's device(s), and only the entity
 * registry says which those are. Home Assistant serves it on the WebSocket
 * API only (`config/entity_registry/list`), through lib/ha-websocket.ts.
 *
 * Kept in memory per family for five minutes, and dropped when a car is added,
 * changed or removed (app/api/vehicles). Only read for a call that could reach
 * a commandable domain while one of the family's cars has control off, so a
 * light, and a household without cars, never waits for it.
 *
 * Not being able to read it is not permission and not a reason to refuse
 * everything: the guard falls back to the entities the car configs name, and
 * says so in the log. A failure is remembered for half a minute, so a Home
 * Assistant that does not answer is not asked again on every tap.
 */

import { getMergedSetting } from "@/lib/integration-secrets";
import { homeAssistantBase } from "@/lib/integration-energy";
import { haWebSocketCommand } from "@/lib/ha-websocket";
import type { HomeAssistantSettings } from "@/types/home-assistant";
import type { EntityDevices, RegistryEntry } from "@/plugins/vehicles/config";

export const ENTITY_DEVICES_TTL_MS = 5 * 60_000;
export const ENTITY_DEVICES_FAILURE_TTL_MS = 30_000;
/** Shorter than a service call's: a command to the car waits for this on a cache miss. */
export const ENTITY_REGISTRY_TIMEOUT_MS = 5_000;

/** The family's Home Assistant, or null when it is not connected. */
export type RegistryConnection = () => Promise<{ base: URL; token: string } | null>;
/** One `config/entity_registry/list`, answered as Home Assistant sends it. */
export type RegistryFetch = (base: URL, token: string) => Promise<unknown>;

export interface EntityDevicesOptions {
  connect?: RegistryConnection;
  fetchRegistry?: RegistryFetch;
  now?: () => number;
}

interface CacheEntry {
  expires: number;
  value: Promise<EntityDevices | null>;
}

const cache = new Map<string, CacheEntry>();

const PY_EDGE_SPACE = /^[\s\u001c-\u001f\u0085]+|[\s\u001c-\u001f\u0085]+$/g;

/** The registry's list → entity id (lower case, as Home Assistant reads ids) → its device and platform. */
export function parseEntityRegistry(list: unknown): Map<string, RegistryEntry> {
  const out = new Map<string, RegistryEntry>();
  if (!Array.isArray(list)) throw new Error("the entity registry is not a list");
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const { entity_id: entityId, device_id: deviceId, platform } = entry as Record<string, unknown>;
    if (typeof entityId !== "string" || typeof deviceId !== "string" || deviceId === "") continue;
    out.set(entityId.replace(PY_EDGE_SPACE, "").toLowerCase(), {
      device: deviceId,
      platform: typeof platform === "string" && platform !== "" ? platform.toLowerCase() : null,
    });
  }
  return out;
}

async function settingsConnection(familyId: string): Promise<{ base: URL; token: string } | null> {
  const settings = await getMergedSetting<HomeAssistantSettings>(familyId, "home_assistant");
  const token = settings?.access_token;
  if (!settings || typeof settings.url !== "string" || typeof token !== "string" || token === "") return null;
  const base = homeAssistantBase(settings.url);
  return base ? { base, token } : null;
}

const websocketRegistry: RegistryFetch = (base, token) =>
  haWebSocketCommand<unknown>(base.toString(), token, { type: "config/entity_registry/list" }, ENTITY_REGISTRY_TIMEOUT_MS);

async function readRegistry(familyId: string, connect: RegistryConnection, fetchRegistry: RegistryFetch): Promise<EntityDevices | null> {
  try {
    const connection = await connect();
    if (!connection) throw new Error("Home Assistant is not connected");
    return parseEntityRegistry(await fetchRegistry(connection.base, connection.token));
  } catch (err) {
    console.warn(
      "car guard: Home Assistant's entity registry could not be read " +
        `(${err instanceof Error ? err.message : "unknown error"}); ` +
        "only the entities the car settings name are guarded until it can be",
    );
    return null;
  }
}

/**
 * The family's entity → device map, from the cache or read now; null when it
 * cannot be read. Only `familyId`'s own Home Assistant is asked.
 */
export function familyEntityDevices(familyId: string, options: EntityDevicesOptions = {}): Promise<EntityDevices | null> {
  const now = options.now ?? Date.now;
  const hit = cache.get(familyId);
  if (hit && hit.expires > now()) return hit.value;
  const connect = options.connect ?? (() => settingsConnection(familyId));
  const entry: CacheEntry = { expires: now() + ENTITY_DEVICES_TTL_MS, value: Promise.resolve(null) };
  entry.value = readRegistry(familyId, connect, options.fetchRegistry ?? websocketRegistry).then((devices) => {
    if (!devices) entry.expires = now() + ENTITY_DEVICES_FAILURE_TTL_MS;
    return devices;
  });
  cache.set(familyId, entry);
  return entry.value;
}

/** Forget the family's map: its cars changed (app/api/vehicles). */
export function invalidateFamilyEntityDevices(familyId: string): void {
  cache.delete(familyId);
}
