import { test, expect } from "@playwright/test";
import { isUnanswered, sendShoppingChange, withQueuedChanges } from "../src/lib/shopping-sync";
import { clearFamilyToken, primeFamilyToken } from "../src/lib/db/family-token";
import { drainableOperations, mergeOperations, supersededBy } from "../src/lib/offline-db";
import type { OfflineQueueOperation } from "../src/types/offline";
import type { ShoppingItem } from "../src/types/database";

/**
 * The shopping list with changes still under way (lib/shopping-sync.ts): what
 * it shows, and what one change becomes on the wire. The browser half is
 * offline-shopping-live.spec.ts.
 */

const FAMILY = "f";
const row = (id: string, name: string, checked = false) => ({ id, name, checked, family_id: FAMILY }) as ShoppingItem;
let seq = 0;
const op = (type: OfflineQueueOperation["type"], id: string, payload: Record<string, unknown> = {}, extra: Partial<OfflineQueueOperation> = {}): OfflineQueueOperation => ({
  id: `op-${++seq}`,
  type,
  table: "shopping_items",
  timestamp: seq * 1000,
  familyId: FAMILY,
  data: type === "create" ? { localId: id, payload } : { serverId: id, payload },
  retryCount: 0,
  status: "pending",
  ...extra,
});
const shown = (rows: ReturnType<typeof withQueuedChanges>) => rows.map((r) => `${r.name}|${!!r.checked}|${r._syncStatus}`);

test("a list fetched again keeps the changes that are still waiting", () => {
  const server = [row("1", "Milk"), row("2", "Bread"), row("3", "Eggs")];
  const queue = [op("update", "1", { checked: true }), op("create", "9", { name: "Butter" }), op("update", "9", { checked: true }, { status: "syncing" }), op("delete", "3")];
  expect(shown(withQueuedChanges(server, queue))).toEqual(["Butter|true|pending", "Milk|true|pending", "Bread|false|synced"]);
  // The new item has arrived and the list knows it: once, not twice.
  expect(shown(withQueuedChanges([row("9", "Butter"), ...server], queue)).filter((r) => r.startsWith("Butter"))).toHaveLength(1);
});

test("changes apply in the order they were made, whatever order they are stored in", () => {
  const first = op("update", "1", { checked: true });
  const second = op("update", "1", { checked: false });
  expect(shown(withQueuedChanges([row("1", "Milk")], [second, first]))).toEqual(["Milk|false|pending"]);
});

test("a change that failed for good is marked, and an item whose delete failed is shown again", () => {
  const failed = { status: "failed" as const };
  const rows = withQueuedChanges([row("1", "Milk"), row("2", "Bread")], [op("update", "1", { checked: true }, failed), op("delete", "2", {}, failed)]);
  expect(shown(rows)).toEqual(["Milk|true|error", "Bread|false|error"]);
});

/** The queue once `arrived` has reached the server. */
function after(arrived: OfflineQueueOperation, queue: OfflineQueueOperation[]) {
  const { dropped, trimmed } = supersededBy(arrived, queue);
  return queue
    .filter((o) => o !== arrived && !dropped.includes(o.id))
    .map((o) => ({ ...o, data: trimmed.find((t) => t.id === o.id)?.data ?? o.data }));
}
const retried = (queue: OfflineQueueOperation[]) =>
  mergeOperations(drainableOperations(queue, { retryFailed: true })).operations.map((o) => [o.type, o.data.payload]);
const FAILED = { status: "failed" as const };

test("a newer change that arrived is not undone by an older one that had failed", () => {
  const tick = op("update", "1", { checked: true }, FAILED);
  const untick = op("update", "1", { checked: false });
  const left = after(untick, [tick, untick]);
  expect(shown(withQueuedChanges([row("1", "Milk")], left))).toEqual(["Milk|false|synced"]);
  expect(retried(left)).toEqual([]);
});

test("what the newer change did not touch can still be tried again", () => {
  const edit = op("update", "1", { checked: true, quantity: 3 }, FAILED);
  const untick = op("update", "1", { checked: false });
  expect(retried(after(untick, [edit, untick]))).toEqual([["update", { quantity: 3 }]]);
});

test("a change that arrived leaves other items, later changes and unsent ones alone", () => {
  const other = op("update", "2", { checked: true }, FAILED);
  const waiting = op("update", "1", { checked: true });
  const arrived = op("update", "1", { checked: false });
  const later = op("update", "1", { checked: true }, FAILED);
  expect(after(arrived, [other, waiting, arrived, later])).toEqual([other, waiting, later]);
});

test("a delete that arrived ends older edits, and a later edit ends a failed delete", () => {
  const edit = op("update", "1", { quantity: 3 }, FAILED);
  const gone = op("delete", "1");
  expect(after(gone, [edit, gone])).toEqual([]);
  const refused = op("delete", "2", {}, FAILED);
  const tick = op("update", "2", { checked: true });
  expect(after(tick, [refused, tick])).toEqual([]);
});

test("nobody answering is told from the server saying no", () => {
  for (const status of [0, 502, 503, 504, 522, 530]) expect(isUnanswered(status), String(status)).toBe(true);
  for (const status of [200, 400, 401, 403, 409, 500]) expect(isUnanswered(status), String(status)).toBe(false);
});

test.describe("on the wire", () => {
  const original = globalThis.fetch;
  let sent: { method: string; url: string; body: Record<string, unknown> | null; prefer: string }[] = [];
  let answers: (() => Promise<Response>)[] = [];
  const json = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  test.beforeEach(() => {
    sent = [];
    answers = [];
    primeFamilyToken("token", Math.floor(Date.now() / 1000) + 3600);
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      sent.push({ method: init.method!, url: String(url), body: init.body ? JSON.parse(String(init.body)) : null, prefer: new Headers(init.headers).get("prefer") ?? "" });
      return answers.shift()!();
    }) as typeof fetch;
  });
  test.afterEach(() => {
    globalThis.fetch = original;
    clearFamilyToken();
  });
  const send = (change: OfflineQueueOperation, timeoutMs = 1_000) => sendShoppingChange(change, { timeoutMs, deviceId: "d" });

  test("a new item carries its id, one queued by an older version too", async () => {
    answers = [json([row("9", "Butter")]), json([row("10", "Jam")])];
    expect((await send(op("create", "9", { name: "Butter" }))).kind).toBe("done");
    await send(op("create", "local_10", { name: "Jam" }));
    expect(sent.map((s) => s.body?.id)).toEqual(["9", "10"]);
    expect(sent[0].prefer).toContain("resolution=ignore-duplicates");
    expect(sent[0].body).toMatchObject({ family_id: FAMILY, source_device_id: "d" });
  });

  test("a new item that had already arrived still gets what was changed on it since", async () => {
    answers = [json([]), json([row("9", "Butter", true)])];
    expect((await send({ ...op("create", "9", { name: "Butter", checked: true }), laterChanges: { checked: true } })).kind).toBe("done");
    expect(sent.map((s) => s.method)).toEqual(["POST", "PATCH"]);
    expect(sent[1].body).toEqual({ checked: true });
  });

  test("silence, a dead line, a refusal and a vanished item are four answers", async () => {
    answers = [() => new Promise(() => {}), () => Promise.reject(new TypeError("Failed to fetch")), json({ message: "no" }, 403), json([])];
    const kinds = [];
    for (let i = 0; i < 4; i++) kinds.push((await send(op("update", "1", { checked: true }), 50)).kind);
    expect(kinds).toEqual(["unanswered", "unanswered", "refused", "gone"]);
  });

  test("without a session nothing is sent: an anonymous edit changes nothing and answers fine", async () => {
    clearFamilyToken();
    answers = [json({ token: null, expiresAt: null, session: "none" })];
    expect((await send(op("update", "1", { checked: true }))).kind).toBe("unanswered");
    expect(sent.filter((s) => s.url.includes("/rest/v1"))).toEqual([]);
  });
});
