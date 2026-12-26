import { test, expect } from "@playwright/test";
import { QueryClient } from "@tanstack/react-query";
import { changeArrived, queueChange, queuedChangesFor } from "../src/hooks/use-offline-queue";
import { updateQueueOperation } from "../src/lib/offline-db";

/**
 * A newer change to an item arrived while an older, failed one keeps only the
 * fields the newer did not set. At no moment may the older one lie over the
 * list with its old value: {quantity: 3} was seen again before the 2 came back.
 *
 * Against a stand-in IndexedDB, just what lib/offline-db.ts asks of it.
 */
type Row = Record<string, unknown>;
const stores = new Map<string, Map<unknown, Row>>();
const later = <T,>(value: () => T) => {
  const request: { result?: T; onsuccess?: () => void; onerror?: () => void } = {};
  setTimeout(() => {
    request.result = value();
    request.onsuccess?.();
  }, 1);
  return request;
};
const objectStore = (name: string) => {
  const rows = stores.get(name) ?? stores.set(name, new Map()).get(name)!;
  const put = (row: Row) => later(() => void rows.set(row.id ?? row.key, structuredClone(row)));
  return {
    put,
    add: put,
    get: (key: unknown) => later(() => structuredClone(rows.get(key))),
    delete: (key: unknown) => later(() => void rows.delete(key)),
    index: () => ({ getAll: (family: string) => later(() => structuredClone([...rows.values()].filter((r) => r.familyId === family))) }),
  };
};
const db = {
  close() {},
  transaction() {
    const tx: { objectStore: typeof objectStore; oncomplete?: () => void } = { objectStore };
    setTimeout(() => tx.oncomplete?.(), 5);
    return tx;
  },
};

test.beforeEach(() => {
  stores.clear();
  (globalThis as Record<string, unknown>).indexedDB = { open: () => later(() => db) };
});
test.afterEach(() => {
  delete (globalThis as Record<string, unknown>).indexedDB;
});

test("the old value of a trimmed change is never on screen again", async () => {
  const change = (payload: Row, sending: boolean) =>
    queueChange({ type: "update", familyId: "f", data: { serverId: "milk", payload } as never, sending });
  const { operation: older } = await change({ quantity: 3, unit: "l" }, false);
  await updateQueueOperation(older.id, { status: "failed", retryCount: 3 });
  const { operation: newer, stored } = await change({ quantity: 2 }, true);
  expect(stored).toBe(true);

  // What the queue lays over the list, oldest change first.
  const quantity = () => Object.assign({}, ...queuedChangesFor("f", "milk").map((op) => op.data.payload)).quantity;
  const seen: unknown[] = [];
  const watching = setInterval(() => seen.push(quantity()), 0);
  await changeArrived(new QueryClient(), newer, [newer.id]);
  clearInterval(watching);

  expect(seen.length).toBeGreaterThan(3);
  expect(seen).not.toContain(3);
  expect(queuedChangesFor("f", "milk").map((op) => op.data.payload)).toEqual([{ unit: "l" }]);
});
