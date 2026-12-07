/**
 * One short-lived snapshot of Home Assistant's `GET /api/states` per family,
 * so every reader on the server asks Home Assistant once instead of once
 * each.
 *
 * - On demand only: nothing runs in the background. A snapshot younger than
 *   SNAPSHOT_MAX_AGE_MS is handed out again; an older one is fetched anew.
 * - Single flight: callers that arrive while a request is out wait for that
 *   request, and all of them get the same snapshot or the same rejection.
 * - A refused token (401/403) is an answer, cached like one, with
 *   `tokenRejected: true` and no states. A network error, a 5xx or an
 *   oversized answer is not cached, so the next call asks again.
 * - The cache key includes a hash of the address and token, so a changed
 *   setting is never answered from the old connection's snapshot.
 *   `invalidateSnapshot` drops a family's snapshot outright (after a service
 *   call has changed something, or the settings were saved).
 *
 * Held on `globalThis`, so every route bundle in the process and a dev
 * server's hot reload share one cache.
 *
 * `io` exists for the specs; the server passes nothing.
 */

import { createHash } from "node:crypto";
import { getMergedSetting } from "@/lib/integration-secrets";
import { homeAssistantBase } from "@/lib/integration-energy";
import type { HomeAssistantSettings } from "@/types/home-assistant";
import { HomeUnavailable, HomeUpstreamError } from "@/lib/home/errors";
import { HA_STATES_MAX_BYTES, HA_TIMEOUT_MS, haStatesUrl, readJsonAtMost, toState, type HaState } from "@/lib/home/ha-client";

export interface Snapshot {
  states: HaState[];
  fetchedAt: number;
  tokenRejected: boolean;
}

export interface SnapshotIo {
  fetch?: typeof fetch;
  now?: () => number;
  settings?: () => Promise<{ url: string; token: string } | null>;
}

export const SNAPSHOT_MAX_AGE_MS = 5_000;

interface Entry {
  snapshot?: Snapshot;
  inflight?: Promise<Snapshot>;
}

const g = globalThis as { __tiedenwerkHaSnapshots?: Map<string, Entry> };
const cache: Map<string, Entry> = (g.__tiedenwerkHaSnapshots ??= new Map());

/** The family's Home Assistant address and token, as `ha-client` reads them. */
async function loadSettings(familyId: string): Promise<{ url: string; token: string } | null> {
  const settings = await getMergedSetting<HomeAssistantSettings>(familyId, "home_assistant");
  if (!settings || typeof settings.url !== "string" || typeof settings.access_token !== "string") return null;
  return { url: settings.url, token: settings.access_token };
}

function cacheKey(familyId: string, url: string, token: string): string {
  return `${familyId}:${createHash("sha256").update(`${url}\n${token}`).digest("hex").slice(0, 16)}`;
}

/** Drop every snapshot of this family, whatever connection it was taken with. */
export function invalidateSnapshot(familyId: string): void {
  const prefix = `${familyId}:`;
  for (const key of cache.keys()) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}

async function fetchSnapshot(base: URL, token: string, doFetch: typeof fetch, fetchedAt: number): Promise<Snapshot> {
  let response: Response;
  try {
    response = await doFetch(haStatesUrl(base), {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(HA_TIMEOUT_MS),
      cache: "no-store",
      redirect: "error",
    });
  } catch {
    throw new HomeUpstreamError("Home Assistant could not be reached");
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => undefined);
    return { states: [], fetchedAt, tokenRejected: true };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new HomeUpstreamError(`Home Assistant returned ${response.status}`);
  }
  let body: unknown;
  try {
    body = await readJsonAtMost(response, HA_STATES_MAX_BYTES);
  } catch (err) {
    if (err instanceof HomeUpstreamError) throw err;
    throw new HomeUpstreamError("Home Assistant returned an unexpected answer");
  }
  if (!Array.isArray(body)) throw new HomeUpstreamError("Home Assistant returned an unexpected answer");
  const states: HaState[] = [];
  for (const item of body) {
    const state = toState(item);
    if (state) states.push(state);
  }
  return { states, fetchedAt, tokenRejected: false };
}

/**
 * The family's current snapshot of `GET /api/states`, at most
 * SNAPSHOT_MAX_AGE_MS old.
 *
 * Throws `HomeUnavailable` (not connected, or the settings unreadable) or
 * `HomeUpstreamError` (asked and no usable answer). A refused token resolves
 * with `tokenRejected: true`.
 */
export async function getSnapshot(familyId: string, io: SnapshotIo = {}): Promise<Snapshot> {
  const now = io.now ?? Date.now;
  let settings: { url: string; token: string } | null;
  try {
    settings = await (io.settings ?? (() => loadSettings(familyId)))();
  } catch {
    // Settings or secrets unreadable: refused, never "assumed connected".
    throw new HomeUnavailable("The Home Assistant settings could not be read");
  }
  if (!settings || typeof settings.token !== "string" || settings.token === "") throw new HomeUnavailable();
  const base = typeof settings.url === "string" ? homeAssistantBase(settings.url) : null;
  if (!base) throw new HomeUnavailable("The Home Assistant address is not usable");

  const key = cacheKey(familyId, settings.url, settings.token);
  let entry = cache.get(key);
  if (!entry) {
    // A new connection for this family: the old one's snapshots are of no further use.
    invalidateSnapshot(familyId);
    entry = {};
    cache.set(key, entry);
  }
  if (entry.snapshot && now() - entry.snapshot.fetchedAt < SNAPSHOT_MAX_AGE_MS) return entry.snapshot;
  if (entry.inflight) return entry.inflight;

  const current = entry;
  const inflight = (async () => {
    try {
      const snapshot = await fetchSnapshot(base, settings.token, io.fetch ?? fetch, now());
      // Written to this entry only: if it was invalidated meanwhile, the
      // result goes nowhere and the next caller asks again.
      current.snapshot = snapshot;
      return snapshot;
    } finally {
      current.inflight = undefined;
    }
  })();
  current.inflight = inflight;
  return inflight;
}
