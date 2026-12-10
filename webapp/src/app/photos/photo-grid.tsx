"use client";

import { useEffect, useMemo, useRef } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { LibraryPhoto } from "@/hooks/use-photo-library";
import { groupPhotosByMonth } from "@/lib/photo-library-view";

/**
 * The square grid, under short month headings where the source knows when
 * its photos were taken ("November 2026"). Immich's list carries no date,
 * so its grid stays one flat wall.
 *
 * More of the library loads as the end comes into view, and the same
 * control is a plain button for anyone who gets there by keyboard.
 */
export function PhotoGrid({
  photos,
  timeZone,
  locale,
  formatDate,
  onOpen,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  photos: LibraryPhoto[];
  timeZone: string | undefined;
  locale: string;
  formatDate: (photo: LibraryPhoto) => string | null;
  onOpen: (index: number) => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  const t = useTranslations("photosViewer");
  const sections = useMemo(() => groupPhotosByMonth(photos, { timeZone, locale }), [photos, timeZone, locale]);

  const more = useRef<HTMLButtonElement>(null);
  const loadMore = useRef(onLoadMore);
  useEffect(() => {
    loadMore.current = onLoadMore;
  }, [onLoadMore]);
  useEffect(() => {
    const el = more.current;
    if (!el || !hasMore || typeof IntersectionObserver === "undefined") return;
    // Well before the end, so the next page is there by the time it is reached.
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) loadMore.current();
    }, { rootMargin: "1200px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, photos.length]);

  return (
    <div className="flex flex-col gap-6" data-testid="photo-grid">
      {sections.map((section) => {
        const headed = section.key !== "all";
        const headingId = `photos-month-${section.key}`;
        return (
          <section
            key={`${section.key}-${section.items[0]?.index ?? 0}`}
            aria-labelledby={headed ? headingId : undefined}
            className="flex flex-col gap-2"
            data-month={section.key}
          >
            {headed && (
              <h2
                id={headingId}
                // The label style without .text-kiosk-label's step up on wide and
                // tall screens: the same size on the wall as everywhere (owner ruling).
                className="px-1 text-[0.8125rem] font-medium uppercase tracking-wide text-[hsl(var(--label-foreground))]"
                data-testid="photo-month-heading"
              >
                {section.label ?? t("undated")}
              </h2>
            )}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {section.items.map(({ photo, index }) => {
                const date = formatDate(photo);
                const label = photo.title ?? (date ? t("photoFromDate", { date }) : t("photoAria", { index: index + 1 }));
                return (
                  <button
                    key={photo.id}
                    type="button"
                    onClick={() => onOpen(index)}
                    data-photo-id={photo.id}
                    data-testid="photo-tile"
                    className="group relative aspect-square overflow-hidden rounded-xl bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    aria-label={label}
                  >
                    <img
                      src={photo.thumbnailUrl}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="size-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                    {photo.title && (
                      <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-2 py-1.5 text-left text-xs text-white">
                        {photo.title}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}

      {hasMore && (
        <div className="flex justify-center py-2">
          <Button
            ref={more}
            variant="outline"
            className="min-h-11 gap-2"
            onClick={onLoadMore}
            disabled={loadingMore}
            data-testid="photo-load-more"
          >
            {loadingMore && <Loader2 className="size-4 animate-spin" aria-hidden />}
            {t("loadMore")}
          </Button>
        </div>
      )}
    </div>
  );
}
