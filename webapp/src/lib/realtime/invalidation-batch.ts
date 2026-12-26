import type { InvalidateQueryFilters, Query, QueryClient } from "@tanstack/react-query";

/**
 * Change events, turned into as few refetches as they mean.
 *
 * The live-update stream delivers one event per changed row, and a sync can
 * change hundreds of rows at once. Invalidating per event refetched each list
 * once per row — and, with React Query's default `cancelRefetch`, cancelled
 * the refetch already under way every time, so on a slow screen nothing ever
 * finished. Measured on production: one 362-row Google sync made a single
 * Home screen fire 1,494 requests in twenty seconds.
 *
 * Here each key is invalidated once per burst: the first event starts a short
 * wait, events for the same key during it add nothing, and the batch goes out
 * when the burst pauses — or after `maxWaitMs` at the latest, so a steady
 * stream still shows its changes.
 *
 * A refetch already running is left to finish, but it may have read the
 * database before the change it is now being told about, and its success would
 * mark the list as fresh. So a query that is fetching when its invalidation
 * goes out is invalidated once more when that fetch is over: at most one
 * request at a time, and the last one started after the last change. A fetch
 * that was cancelled is not followed up: whoever cancelled it (an optimistic
 * update) is about to write, and reading before that write is through would
 * put the old state back on screen. The list is only marked stale.
 *
 * Only `invalidateQueries` goes through here. Anything that has to read the
 * cache at the moment of the event (a creature cheering for a ticked task)
 * still uses the real client.
 */
export interface InvalidationBatch {
  invalidateQueries(filters: InvalidateQueryFilters): void;
  /** Drop what is pending (the stream closed, the family changed). */
  dispose(): void;
}

export function invalidationBatch(
  client: QueryClient,
  { delayMs = 300, maxWaitMs = 1500 }: { delayMs?: number; maxWaitMs?: number } = {},
): InvalidationBatch {
  const pending = new Map<string, InvalidateQueryFilters>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let firstAt = 0;

  /** Fetching while a change was announced, with how to refetch them once they are done. */
  const readTooEarly = new Map<Query, InvalidateQueryFilters["refetchType"]>();
  let disposals = 0;
  let stopWatching: (() => void) | null = null;

  const watch = () => {
    stopWatching ??= client.getQueryCache().subscribe((event) => {
      const { query } = event;
      if (event.type !== "updated" && event.type !== "removed") return;
      if (!readTooEarly.has(query)) return;
      if (event.type === "updated" && query.state.fetchStatus !== "idle") return;
      const refetchType = readTooEarly.get(query);
      readTooEarly.delete(query);
      if (readTooEarly.size === 0) unwatch();
      if (event.type === "removed") return;
      if (event.action.type !== "success" && event.action.type !== "error") {
        // Cancelled.
        query.invalidate();
        return;
      }
      // Not from inside the finishing fetch's own notification.
      const before = disposals;
      setTimeout(() => {
        if (before === disposals) invalidate({ queryKey: query.queryKey, exact: true, refetchType });
      }, 0);
    });
  };
  const unwatch = () => {
    stopWatching?.();
    stopWatching = null;
  };

  const invalidate = (filters: InvalidateQueryFilters) => {
    for (const query of client.getQueryCache().findAll({ ...filters, fetchStatus: "fetching" })) {
      readTooEarly.set(query, filters.refetchType);
    }
    if (readTooEarly.size > 0) watch();
    void client.invalidateQueries(filters, { cancelRefetch: false });
  };

  const flush = () => {
    timer = null;
    firstAt = 0;
    const batch = [...pending.values()];
    pending.clear();
    for (const filters of batch) invalidate(filters);
  };

  return {
    invalidateQueries(filters) {
      // A predicate has no key to collapse on; it is rare (a resync), so it
      // goes out at once, after whatever is already waiting.
      if (filters.predicate) {
        if (timer) clearTimeout(timer);
        flush();
        invalidate(filters);
        return;
      }
      const { queryKey, exact, type, refetchType } = filters;
      pending.set(JSON.stringify([queryKey ?? null, exact ?? null, type ?? null, refetchType ?? null]), filters);

      const now = Date.now();
      if (!timer) firstAt = now;
      else clearTimeout(timer);
      timer = setTimeout(flush, Math.max(0, Math.min(delayMs, firstAt + maxWaitMs - now)));
    },
    dispose() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending.clear();
      disposals += 1;
      readTooEarly.clear();
      unwatch();
    },
  };
}
