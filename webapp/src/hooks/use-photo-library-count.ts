"use client";

import { usePhotoLibrary } from "./use-photo-library";

/**
 * How many photos the configured source has, for the plugin's nav gating.
 *
 * The same request the Photos page and the Home photo make (one shared
 * query), so asking costs nothing extra. A source that failed or a NAS that
 * is asleep counts as "something there": the entry stays, and the page says
 * what is wrong. Before, both hid Photos from the nav as if the family had
 * none.
 */
export function usePhotoLibraryCount(): { count: number | undefined; loading: boolean } {
  const { photos, isLoading, state } = usePhotoLibrary();
  if (isLoading) return { count: undefined, loading: true };
  return { count: state === "error" || state === "asleep" ? Math.max(1, photos.length) : photos.length, loading: false };
}
