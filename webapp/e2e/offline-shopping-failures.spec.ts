import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STALE_SYNCING_MS, drainableOperations, staleSyncingIds } from "../src/lib/offline-db";
import type { OfflineQueueOperation } from "../src/types/offline";
import { codeOnly } from "./source-helpers";

/**
 * The shopping list's offline queue: which rows a drain may send.
 *
 *  - A reload while a drain was sending left its rows on "syncing". Nothing
 *    ever looked at a syncing row again, so those edits were never sent.
 *  - A row that had failed `maxRetries` times was still sent by every
 *    automatic drain, because the drain read "failed" rows as pending.
 *
 * What the list shows meanwhile is in offline-shopping-sync.spec.ts; the whole
 * thing in a browser, over a line that breaks, a refused edit put back
 * included, in offline-shopping-live.spec.ts.
 */

const NOW = 1_800_000_000_000;

function op(id: string, status: OfflineQueueOperation["status"], extra: Partial<OfflineQueueOperation> = {}): OfflineQueueOperation {
  return {
    id,
    type: "update",
    table: "shopping_items",
    timestamp: NOW - 10_000,
    familyId: "f",
    data: { serverId: `item-${id}`, payload: { checked: true } },
    retryCount: 0,
    status,
    ...extra,
  };
}

test.describe("the offline queue", () => {
  test("a row left syncing by an earlier page is put back; one being sent now is not", () => {
    const ops = [
      op("old-build", "syncing"), // marked before syncStartedAt existed
      op("reloaded", "syncing", { syncStartedAt: NOW - STALE_SYNCING_MS - 1 }),
      op("in-flight", "syncing", { syncStartedAt: NOW - 5_000 }),
      op("waiting", "pending"),
      op("gave-up", "failed", { retryCount: 3 }),
    ];
    expect(staleSyncingIds(ops, NOW)).toEqual(["old-build", "reloaded"]);
  });

  test("an automatic drain sends pending rows only; a retry the user asked for sends failed ones too", () => {
    const ops = [op("a", "pending"), op("b", "failed", { retryCount: 3 }), op("c", "syncing", { syncStartedAt: NOW })];
    expect(drainableOperations(ops, { retryFailed: false }).map((o) => o.id)).toEqual(["a"]);
    expect(drainableOperations(ops, { retryFailed: true }).map((o) => o.id)).toEqual(["a", "b"]);
  });

  test("a change waits for the one before it, and for an item the server would not add", () => {
    const later = op("later", "pending", { data: { serverId: "milk", payload: { checked: false } } });
    const sending = op("now", "syncing", { syncStartedAt: NOW, data: { serverId: "milk", payload: { checked: true } } });
    const refused = op("new", "failed", { type: "create", data: { localId: "bread", payload: { name: "Bread" } } });
    const tick = op("tick", "pending", { data: { serverId: "bread", payload: { checked: true } } });
    const ops = [sending, later, refused, tick, op("a", "pending")];
    expect(drainableOperations(ops, { retryFailed: false }).map((o) => o.id)).toEqual(["a"]);
    expect(drainableOperations(ops, { retryFailed: true }).map((o) => o.id)).toEqual(["new", "tick", "a"]);
  });

  test("the hook recovers stale rows, stamps what it sends, and retries failed rows only on request", () => {
    const hook = codeOnly(readFileSync(join(__dirname, "..", "src", "hooks", "use-offline-queue.ts"), "utf8"));
    expect(hook).toMatch(/await recoverStaleSyncing\(familyId\)/);
    expect(hook).toMatch(/status: "syncing", syncStartedAt: Date\.now\(\), attempted: true/);
    expect(hook).toMatch(/getPendingOperations\(familyId, \{ retryFailed \}\)/);
    const shopping = codeOnly(readFileSync(join(__dirname, "..", "src", "hooks", "use-offline-shopping.ts"), "utf8"));
    expect(shopping).toMatch(/processQueue\(\{ retryFailed: true \}\)/);
    // The dead helper is gone: it deleted "syncing" rows, i.e. unsent edits.
    const db = readFileSync(join(__dirname, "..", "src", "lib", "offline-db.ts"), "utf8");
    expect(db).not.toMatch(/clearSyncedOperations/);
  });
});
