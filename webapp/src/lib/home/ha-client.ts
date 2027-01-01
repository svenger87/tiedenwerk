/**
 * The only way the Integration API's home routes talk to Home Assistant.
 *
 * Deliberately not `/api/homeassistant/services`, the session route the
 * screens use: that one forwards whatever domain, service and data it is
 * given. Here the domain and service have already passed `decideHomeAction`
 * (`lib/home/policy.ts`), and this module only adds what every request to
 * Home Assistant must have:
 *
 * - the base from `homeAssistantBase()` — http(s) only, no credentials, query
 *   or fragment in the configured URL — or no request at all;
 * - every path segment `encodeURIComponent`-ed;
 * - `redirect: "error"`, so a redirect cannot carry the bearer token
 *   somewhere else, and a 10 s timeout;
 * - the token in a header only, and never in an error message.
 *
 * `io` exists for the specs (a stub `fetch` and settings loader); the routes
 * never pass it.
 */

import { getMergedSetting } from "@/lib/integration-secrets";
import { homeAssistantBase } from "@/lib/integration-energy";
import type { HomeAssistantSettings } from "@/types/home-assistant";
import { HomeUnavailable, HomeUpstreamError, UnsafeServiceCall, VehicleControlOff, VehicleControlUnknown } from "@/lib/home/errors";
import { checkVehicleCommand, type GuardVehicleRow } from "@/lib/vehicles/control-guard";
import { familyEntityDevices } from "@/lib/vehicles/device-registry";
import type { EntityDevices } from "@/plugins/vehicles/config";
// A cycle, deliberately: the snapshot takes its connection rule and request
// from this module, and `getHaStates` reads the snapshot. Neither touches the
// other while the modules load.
import { getSnapshot, invalidateSnapshot } from "@/lib/ha/snapshot";

export interface HaState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  /** When the state or an attribute last changed, as Home Assistant reports it. */
  last_updated?: string;
  /** When the state itself last changed (attributes not counted); the screens show it. */
  last_changed?: string;
  /**
   * When it was last reported, changed or not. Only out of `GET /api/states`:
   * the live connection does not carry it, older versions do not have it, and
   * some integrations (MQTT) report changes alone.
   */
  last_reported?: string;
}

export interface HaIo {
  fetch?: typeof fetch;
  loadSettings?: (familyId: string) => Promise<HomeAssistantSettings | null>;
  /** The family's cars, for the car-control check (`checkVehicleCommand`). */
  loadVehicles?: (familyId: string) => Promise<GuardVehicleRow[]>;
  /** The family's entity registry (entity → device), for the same check; null when unreadable. */
  loadEntityDevices?: (familyId: string) => Promise<EntityDevices | null>;
}

export const HA_TIMEOUT_MS = 10_000;
/**
 * The most of `GET /api/states` read — by the home catalogue, the vehicles
 * and the energy read alike, all of which fetch the whole list to pick out
 * a few entities. A large install's list passes 2 MiB (every entity with
 * its attributes, and energy dashboards come with many), so 2 MiB refused
 * real households. Still a cap: the answer is buffered in memory.
 */
export const HA_STATES_MAX_BYTES = 16 * 1024 * 1024;
/** The most of one entity's `GET /api/states/{id}` read. */
export const HA_STATE_MAX_BYTES = 256 * 1024;

/** `path` under the configured base, keeping any base path a reverse proxy added. */
export function haUrl(base: URL, path: string): URL {
  return new URL(`${base.pathname.replace(/\/$/, "")}${path}`, base);
}

export function haStatesUrl(base: URL): URL {
  return haUrl(base, "/api/states");
}

/** One entity's state; the id is one percent-encoded path segment. */
export function haStateUrl(base: URL, entityId: string): URL {
  return haUrl(base, `/api/states/${encodeURIComponent(entityId)}`);
}

export function haServiceUrl(base: URL, domain: string, service: string): URL {
  return haUrl(base, `/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`);
}

/** The family's Home Assistant base and token, or `HomeUnavailable`. */
export async function haConnection(familyId: string, io: HaIo): Promise<{ base: URL; token: string }> {
  const load = io.loadSettings
    ?? ((id: string) => getMergedSetting<HomeAssistantSettings>(id, "home_assistant"));
  let settings: HomeAssistantSettings | null;
  try {
    settings = await load(familyId);
  } catch {
    // Settings or secrets unreadable: refused, never "assumed connected".
    throw new HomeUnavailable("The Home Assistant settings could not be read");
  }
  const token = settings?.access_token;
  if (!settings || typeof settings.url !== "string" || typeof token !== "string" || token === "") {
    throw new HomeUnavailable();
  }
  const base = homeAssistantBase(settings.url);
  if (!base) throw new HomeUnavailable("The Home Assistant address is not usable");
  return { base, token };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The body as JSON, refusing more than `maxBytes` — announced or actually sent. */
export async function readJsonAtMost(response: Response, maxBytes: number): Promise<unknown> {
  const announced = Number(response.headers.get("content-length"));
  if (Number.isFinite(announced) && announced > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new HomeUpstreamError("Home Assistant's answer was too large");
  }
  if (!response.body) throw new HomeUpstreamError("Home Assistant returned an empty answer");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new HomeUpstreamError("Home Assistant's answer was too large");
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** One `/api/states` item as an `HaState`, or null when it is not one. */
export function toState(item: unknown): HaState | null {
  if (!isPlainObject(item)) return null;
  const { entity_id: id, state, attributes, last_updated: lastUpdated, last_changed: lastChanged, last_reported: lastReported } = item;
  if (typeof id !== "string" || typeof state !== "string") return null;
  const out: HaState = { entity_id: id, state, attributes: isPlainObject(attributes) ? attributes : {} };
  if (typeof lastUpdated === "string") out.last_updated = lastUpdated;
  if (typeof lastChanged === "string") out.last_changed = lastChanged;
  if (typeof lastReported === "string") out.last_reported = lastReported;
  return out;
}

async function haGet(familyId: string, url: (base: URL) => URL, io: HaIo): Promise<Response> {
  const { base, token } = await haConnection(familyId, io);
  return haFetch(url(base), token, io.fetch ?? fetch);
}

/**
 * One GET to Home Assistant with the hardening every read needs: token in a
 * header only, `redirect: "error"`, the 10 s timeout, no caching. A network
 * failure or timeout is `HomeUpstreamError`; the status is the caller's to read.
 */
export async function haFetch(url: URL, token: string, doFetch: typeof fetch = fetch): Promise<Response> {
  try {
    return await doFetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(HA_TIMEOUT_MS),
      cache: "no-store",
      redirect: "error",
    });
  } catch {
    throw new HomeUpstreamError("Home Assistant could not be reached");
  }
}

/**
 * One entity's current state, from `GET /api/states/{entity_id}` — for
 * reading or acting on one device, without fetching every state in the
 * house. Undefined when Home Assistant does not know the entity (404).
 *
 * Throws `HomeUnavailable` (not connected) or `HomeUpstreamError` (asked and
 * no usable answer, including an answer about a different entity).
 */
export async function getHaState(familyId: string, entityId: string, io: HaIo = {}): Promise<HaState | undefined> {
  const response = await haGet(familyId, (base) => haStateUrl(base, entityId), io);
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new HomeUpstreamError(`Home Assistant returned ${response.status}`);
  }
  let body: unknown;
  try {
    body = await readJsonAtMost(response, HA_STATE_MAX_BYTES);
  } catch (err) {
    if (err instanceof HomeUpstreamError) throw err;
    throw new HomeUpstreamError("Home Assistant returned an unexpected answer");
  }
  const state = toState(body);
  if (!state || state.entity_id !== entityId) throw new HomeUpstreamError("Home Assistant returned an unexpected answer");
  return state;
}

/**
 * The current state of the given entities, from the family's shared snapshot
 * of `GET /api/states` (lib/ha/snapshot.ts, at most 5 s old) — the same list
 * every other server reader uses, filtered here so nothing outside
 * `entityIds` leaves this function. An entity Home Assistant does not report
 * is simply absent from the map. For listing the catalogue; one device is
 * read with `getHaState`. The answer is read up to HA_STATES_MAX_BYTES.
 *
 * Throws `HomeUnavailable` (not connected) or `HomeUpstreamError` (asked and
 * no usable answer; a refused token is "returned 401", as it always was).
 */
export async function getHaStates(familyId: string, entityIds: readonly string[], io: HaIo = {}): Promise<Map<string, HaState>> {
  const snapshot = await getSnapshot(familyId, io);
  if (snapshot.tokenRejected) throw new HomeUpstreamError("Home Assistant returned 401");

  // The snapshot is shared: read from it, never write to it.
  const wanted = new Set(entityIds);
  const found = new Map<string, HaState>();
  for (const state of snapshot.states) {
    if (wanted.has(state.entity_id)) found.set(state.entity_id, state);
  }
  // In the order asked for, not Home Assistant's.
  return new Map(entityIds.filter((id) => found.has(id)).map((id) => [id, found.get(id)!]));
}

/**
 * Call one service on one entity. The body is exactly `data` plus the
 * entity id, which is written last so no key in `data` can retarget the call
 * (the policy refuses `entity_id` in data anyway).
 *
 * Throws `HomeUnavailable` before any request when Home Assistant is not
 * connected. A network failure or timeout is `{ ok: false, status: 0 }`: the
 * action may or may not have happened, which the caller has to say.
 *
 * A call Home Assistant accepted drops the family's snapshot, so the next
 * read (the assistant checking what it just did) asks again rather than
 * answering the state from before the action.
 */
export async function callHaService(
  familyId: string,
  domain: string,
  service: string,
  entityId: string,
  data: Record<string, unknown>,
  io: HaIo = {},
): Promise<{ ok: boolean; status: number }> {
  // A car with control off takes no command from the assistant either — the
  // same check the screens' service route makes. Here, so that every way an
  // assistant's action reaches Home Assistant (run at once, or confirmed
  // later) passes it. Throws before anything is sent.
  const body = { ...data, entity_id: entityId };
  const verdict = await checkVehicleCommand(
    familyId,
    domain,
    body,
    io.loadVehicles,
    // The registry from this family's Home Assistant, reached as every other request here is.
    io.loadEntityDevices ?? ((id) => familyEntityDevices(id, { connect: () => haConnection(id, io) })),
  );
  if (!verdict.ok) {
    if (verdict.reason === "control_off") throw new VehicleControlOff(verdict.nickname);
    if (verdict.reason === "unavailable") throw new VehicleControlUnknown();
    throw new UnsafeServiceCall();
  }
  const { base, token } = await haConnection(familyId, io);
  const doFetch = io.fetch ?? fetch;
  try {
    const response = await doFetch(haServiceUrl(base, domain, service), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(HA_TIMEOUT_MS),
      cache: "no-store",
      redirect: "error",
    });
    // The answer (the changed states) is not needed and not passed on.
    await response.body?.cancel().catch(() => undefined);
    if (response.ok) invalidateSnapshot(familyId);
    return { ok: response.ok, status: response.status };
  } catch {
    return { ok: false, status: 0 };
  }
}
