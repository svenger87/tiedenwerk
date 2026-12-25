/** How soon a photo list is asked for again after a request for it failed. */
export const PHOTO_RETRY_MS = 2 * 60_000;

/**
 * The refetch interval of a screensaver photo list: `everyMs`, and sooner
 * while the last request failed. The list on screen stays meanwhile, as long
 * as the query throws: React Query keeps the last good answer over an error,
 * and would keep an empty one over a good list if it were handed [] instead.
 */
export function photoRefetchInterval(everyMs: number) {
  return (query: { state: { status: string } }): number =>
    query.state.status === "error" ? Math.min(PHOTO_RETRY_MS, everyMs) : everyMs;
}
