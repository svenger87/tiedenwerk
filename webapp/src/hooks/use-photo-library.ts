"use client";

import { useMemo } from "react";
import { usePhotoSourceSetting, type PhotoSourceId } from "./use-photo-source";
import { useImmichPhotos, useImmichStatus, isImmichConnected } from "./use-immich";
import { useDlnaLibrary } from "./use-dlna";
import { useIcloudPhotos } from "./use-icloud";
import { useFamilyPhotos } from "./use-family-photos";
import { displayTitle, photoLibraryState, type PhotoLibraryState } from "@/lib/photo-library-view";

/**
 * The configured photo library, for browsing rather than for a slideshow.
 *
 * `usePhotoSource` next door serves the screensaver: a shuffled handful,
 * refreshed slowly, metadata shaped for a caption overlay. A viewer wants the
 * opposite — everything the source has, in order, with whatever title the
 * source knows. Sharing one hook between the two would have meant one of them
 * settling for the other's answer.
 *
 * What both share is the `photo_source` setting, so the viewer follows the
 * same choice the screensaver does without a second thing to configure.
 */
export interface LibraryPhoto {
  id: string;
  /** Full-size, already proxied where the source needs it. */
  url: string;
  /** Smaller rendition when the source offers one; falls back to `url`. */
  thumbnailUrl: string;
  /** The source's caption, or null. A bare camera file name is left out (lib/photo-library-view.ts). */
  title: string | null;
  /** The date to show under the photo: when it was taken, else when it was added. */
  date: string | null;
  /** When it was taken, only: what the grid's month headings are built from. */
  takenAt: string | null;
  /** The place's own UTC offset, where the source knows it (see photoMonthKey). */
  utcOffsetSec?: number | null;
  /** Where it was taken, as a name ("Hannover"), when the source says. */
  place?: string | null;
  /** Known only for the uploaded library; see RFC-009 3.4. */
  width?: number | null;
  height?: number | null;
}

/**
 * Unsplash is a screensaver source and not a library.
 *
 * It has no album to walk and no notion of "your photos" — it hands out a
 * curated set that rotates monthly. Browsing it would mean asking Unsplash for
 * a page of images every time somebody opens the viewer, against a demo-tier
 * rate limit shared by the whole instance, to show a stranger's photographs in
 * a screen headed "your photos". So the viewer declines, and says why.
 */
export function isBrowsableSource(source: PhotoSourceId | undefined): boolean {
  return source !== "unsplash";
}

/** How many photos a non-paged source is asked for: the route's own ceiling. */
const ICLOUD_LIMIT = 500;
const IMMICH_LIMIT = 200;

export interface PhotoLibrary {
  photos: LibraryPhoto[];
  /** The library's size where the source says (the uploaded one); else the photos loaded. */
  total: number;
  isLoading: boolean;
  source: PhotoSourceId | undefined;
  /** True when the source is configured but has nothing to show. */
  isEmpty: boolean;
  /** The chosen source's request failed and nothing is loaded: not the same as empty. */
  isError: boolean;
  /** The NAS did not answer (DLNA): not the same as an empty folder either. */
  unreachable: boolean;
  /** The chosen source feeds the idle screen and cannot be browsed. */
  screensaverOnly: boolean;
  /** Which of the page's states this is (lib/photo-library-view.ts). */
  state: PhotoLibraryState;
  /** More photos than are loaded; `loadMore` reads the next page. */
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  retry: () => void;
}

/**
 * The configured library. One query per source, shared by every reader:
 * the Photos page, the Home photo and the nav entry ask the same request,
 * so the Home photo is always one the page can open.
 */
export function usePhotoLibrary({ albumId }: { albumId?: string } = {}): PhotoLibrary {
  const { data: source, isLoading: sourceLoading } = usePhotoSourceSetting();

  // Each source hook is gated on being the selected one, so browsing the
  // viewer does not wake up an Immich server that nobody asked about.
  // Selected *and* set up. A family whose source is Immich but who has not
  // connected it — the state every fresh install is in, since Immich is the
  // default — would otherwise have every page ask a server that is not there
  // and be told 401 for it. What "set up" means is `isImmichConnected`, which
  // is not the same as "the browser can see an API key": it never can.
  const { data: immichSettings } = useImmichStatus();
  const immichConnected = isImmichConnected(immichSettings);

  const immich = useImmichPhotos(albumId, IMMICH_LIMIT, false, source === "immich" && immichConnected);
  const dlna = useDlnaLibrary(albumId, source === "dlna");
  const icloud = useIcloudPhotos(ICLOUD_LIMIT, source === "icloud");
  const uploaded = useFamilyPhotos(source === "upload");

  const photos = useMemo<LibraryPhoto[]>(() => {
    switch (source) {
      case "upload":
        return (uploaded.data?.photos ?? []).map((p) => ({
          id: p.id,
          url: p.url ?? "",
          thumbnailUrl: p.thumbnailUrl ?? p.url ?? "",
          // Uploaded photos carry no caption of their own — there is nowhere
          // for one to have come from, and inventing a filename-derived title
          // would put "IMG_4821" under every picture.
          title: null,
          date: p.takenAt ?? p.uploadedAt,
          takenAt: p.takenAt,
          // A camera clock without an offset is stored as if UTC (see
          // use-photo-source.ts): read back at 0, its day is the camera's.
          utcOffsetSec: p.takenAtUtcOffsetSec ?? 0,
          place: p.locationName,
          width: p.width,
          height: p.height,
        }));
      case "dlna":
        return (dlna.data?.photos ?? []).map((p) => ({
          id: p.id,
          url: p.url,
          thumbnailUrl: p.thumbnailUrl ?? p.url,
          title: displayTitle(p.title),
          date: p.date,
          takenAt: p.date,
        }));
      case "icloud":
        return (icloud.data ?? []).map((p) => ({
          id: p.id,
          url: p.url,
          // Apple signs one URL per rendition and we asked for the largest;
          // there is no cheaper thumbnail to point at.
          thumbnailUrl: p.url,
          title: displayTitle(p.caption),
          date: p.dateCreated,
          takenAt: p.dateCreated,
          utcOffsetSec: p.dateCreatedUtcOffsetSec ?? null,
          place: p.locationName ?? null,
          width: p.width,
          height: p.height,
        }));
      case "unsplash":
        // Nothing, on purpose — see `screensaverOnly` below.
        return [];
      default:
        // Immich's list carries no date, so its grid stays flat.
        return (immich.data ?? []).map((p) => ({
          id: p.id,
          url: p.url,
          thumbnailUrl: p.url,
          title: null,
          date: null,
          takenAt: null,
        }));
    }
  }, [source, immich.data, dlna.data, icloud.data, uploaded.data]);

  const active =
    source === "upload" ? uploaded : source === "dlna" ? dlna : source === "icloud" ? icloud : source === "unsplash" ? null : immich;
  const isLoading = sourceLoading || (!!active && active.isLoading);
  const isError = !!active && active.isError && active.data === undefined;
  const unreachable = source === "dlna" && dlna.data?.unreachable === true;
  const screensaverOnly = !isBrowsableSource(source);
  const paged = source === "upload" ? uploaded : source === "dlna" ? dlna : null;

  const state = photoLibraryState({ isLoading, isError, unreachable, count: photos.length, screensaverOnly });

  return {
    photos,
    total: source === "upload" ? Math.max(uploaded.data?.total ?? 0, photos.length) : photos.length,
    isLoading,
    source,
    isError,
    unreachable,
    isEmpty: state === "empty",
    screensaverOnly,
    state,
    hasMore: !!paged?.hasNextPage,
    loadingMore: !!paged?.isFetchingNextPage,
    loadMore: () => {
      if (paged?.hasNextPage && !paged.isFetchingNextPage) void paged.fetchNextPage();
    },
    retry: () => {
      if (active) void active.refetch();
    },
  };
}
