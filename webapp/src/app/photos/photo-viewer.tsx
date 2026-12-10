"use client";

import { useEffect, useRef, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { motion } from "framer-motion";
import { ChevronLeft, ChevronRight, Pause, Play, Trash2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import type { LibraryPhoto } from "@/hooks/use-photo-library";
import { swipeStep } from "@/lib/photo-library-view";
import { createSlideshow, slideshowIntervalMs } from "@/lib/photo-slideshow";
import { holdForSlideshow } from "@/lib/slideshow-hold";
import { cn } from "@/lib/utils";

/**
 * The full-screen photo.
 *
 * A Radix dialog underneath (the same primitive as every sheet), so focus
 * moves into it, Tab stays inside, the page behind does not scroll, and
 * Escape closes. It was a hand-built overlay: focus stayed on the grid tile
 * and four Tabs walked the photos *behind* it.
 *
 * The backdrop is plain black, not 95 %: the page header showed through
 * beside the date. ‹ › sit on the same dark disc as ✕, so they stay visible
 * on a bright photo, and a swipe (finger or mouse) steps as they do.
 */
export function PhotoViewer({
  photos,
  index,
  total,
  formatDate,
  onStep,
  onClose,
  onReturnFocus,
  canDelete,
  onDelete,
  intervalSeconds,
}: {
  photos: LibraryPhoto[];
  /** The photo on screen, or null when the viewer is closed. */
  index: number | null;
  /** The library's size, for "3 of 230" while later pages are still unread. */
  total: number;
  formatDate: (photo: LibraryPhoto) => string | null;
  onStep: (delta: number) => void;
  onClose: () => void;
  /** Called with the photo on screen as the viewer closes, to focus its tile. */
  onReturnFocus: (photoId: string) => void;
  canDelete: boolean;
  onDelete: (photo: LibraryPhoto) => Promise<void>;
  /** The screensaver's photo interval, for the slideshow. */
  intervalSeconds: number;
}) {
  const t = useTranslations("photosViewer");
  const photo = index !== null ? photos[index] ?? null : null;
  const photoId = photo?.id ?? null;
  const lastShown = useRef<string | null>(null);
  useEffect(() => {
    if (photoId) lastShown.current = photoId;
  }, [photoId]);

  // The slideshow: from the photo on screen, at the screensaver's pace,
  // until anything is touched. Re-armed on every photo, so a step by hand
  // gives the new photo its full time too.
  const [playing, setPlaying] = useState(false);
  const stepRef = useRef(onStep);
  useEffect(() => {
    stepRef.current = onStep;
  }, [onStep]);
  const intervalMs = slideshowIntervalMs(intervalSeconds);
  const isOpen = photo !== null;
  useEffect(() => {
    if (!playing || !isOpen) return;
    const show = createSlideshow(intervalMs, () => stepRef.current(1));
    show.start();
    return () => show.stop();
  }, [playing, isOpen, photoId, intervalMs]);
  // Somebody is watching: no screensaver over it, and a wall screen does not
  // walk back to Home under it (lib/slideshow-hold.ts). Let go when it stops.
  useEffect(() => {
    if (!playing || !isOpen) return;
    return holdForSlideshow();
  }, [playing, isOpen]);
  // Closing ends it: the next photo opened starts still.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the viewer closed; the slideshow stops with it
    if (!isOpen) setPlaying(false);
  }, [isOpen]);

  // A tap that stops the slideshow does only that, not close or step too.
  const swallowClick = useRef(false);
  const playButton = useRef<HTMLButtonElement>(null);

  // Swipes: where the pointer went down, compared where it came up.
  const down = useRef<{ x: number; y: number } | null>(null);

  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const date = photo ? formatDate(photo) : null;
  // "7. November 2026 · Hannover": the place where the source knows it.
  const dateLine = photo ? [date, photo.place].filter(Boolean).join(" · ") : "";
  const name = photo ? photo.title ?? (date ? t("photoFromDate", { date }) : t("photo")) : t("photo");
  const position = index !== null ? t("position", { current: index + 1, total: Math.max(total, photos.length) }) : "";

  const disc =
    "inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center rounded-full border border-white/25 bg-black/55 text-white transition-colors hover:bg-black/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white";

  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          data-testid="photo-viewer"
          data-playing={playing ? "" : undefined}
          className="fixed inset-0 z-50 flex flex-col bg-black text-white outline-none"
          onOpenAutoFocus={(e) => {
            // The dialog itself, named after the photo, rather than its first
            // button: a screen reader hears which photo opened.
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (lastShown.current) onReturnFocus(lastShown.current);
          }}
          tabIndex={-1}
          // Nothing lies outside a full-screen photo but a toast and the
          // delete confirmation; a click or focus there is not a request to
          // close it (focus returning from the confirmation once did).
          onInteractOutside={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (confirming) return;
            if (e.key === "ArrowRight") {
              setPlaying(false);
              onStep(1);
            } else if (e.key === "ArrowLeft") {
              setPlaying(false);
              onStep(-1);
            }
          }}
          onPointerDownCapture={(e) => {
            // A new press starts clean. A finger's swipe sets the flag below
            // and is followed by no click, so without this the next tap (✕,
            // ‹ ›, Löschen) was the click swallowed instead.
            swallowClick.current = false;
            if (!playing) return;
            if (playButton.current?.contains(e.target as Node)) return;
            setPlaying(false);
            swallowClick.current = true;
          }}
          onClickCapture={(e) => {
            if (!swallowClick.current) return;
            swallowClick.current = false;
            e.stopPropagation();
            e.preventDefault();
          }}
        >
          <DialogPrimitive.Title className="sr-only">{name}</DialogPrimitive.Title>

          {/* The top safe area because a wall tablet running full-screen, or
              an installed iPhone, puts a status bar over the top of the
              viewport, and the close button is the one control that must
              never be under it. */}
          <div
            className="flex items-start justify-between gap-3 px-4 pb-3 pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))]"
            style={{ paddingTop: "calc(1rem + var(--safe-top))" }}
          >
            <div className="min-w-0 pt-1">
              {photo?.title && <p className="truncate font-medium">{photo.title}</p>}
              {dateLine && (
                <p className="truncate text-sm text-white/70" data-testid="photo-viewer-date">
                  {dateLine}
                </p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                ref={playButton}
                type="button"
                onClick={() => setPlaying((p) => !p)}
                aria-pressed={playing}
                data-testid="photo-slideshow"
                className={cn(disc, "gap-2 px-4")}
              >
                {playing ? <Pause className="size-5" aria-hidden /> : <Play className="size-5" aria-hidden />}
                <span className="text-sm font-medium">{playing ? t("slideshowStop") : t("slideshow")}</span>
              </button>
              <DialogPrimitive.Close aria-label={t("close")} className={disc}>
                <X className="size-6" aria-hidden />
              </DialogPrimitive.Close>
            </div>
          </div>

          <div
            className="relative flex min-h-0 flex-1 touch-none select-none items-center justify-center overflow-hidden px-4"
            data-testid="photo-viewer-stage"
            onPointerDown={(e) => {
              down.current = { x: e.clientX, y: e.clientY };
            }}
            onPointerUp={(e) => {
              const start = down.current;
              down.current = null;
              if (!start) return;
              const dir = swipeStep(e.clientX - start.x, e.clientY - start.y);
              if (dir !== 0) {
                // The click a mouse sends after a drag is not a tap on the
                // backdrop. A finger sends none; the next press clears it.
                swallowClick.current = true;
                onStep(dir);
              }
            }}
            onPointerCancel={() => {
              down.current = null;
            }}
            // Tapping the black surround closes, which is what people try
            // first on a touch panel. The photo and the controls do not.
            onClick={(e) => {
              if (e.target === e.currentTarget) onClose();
            }}
          >
            {photo && (
              <motion.img
                key={photo.id}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.25 }}
                src={photo.url}
                alt=""
                draggable={false}
                className="max-h-full max-w-full object-contain"
                data-testid="photo-viewer-image"
              />
            )}

            <button
              type="button"
              onClick={() => onStep(-1)}
              aria-label={t("previous")}
              className={cn(disc, "absolute left-[max(0.75rem,env(safe-area-inset-left,0px))] top-1/2 -translate-y-1/2")}
            >
              <ChevronLeft className="size-7" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => onStep(1)}
              aria-label={t("next")}
              className={cn(disc, "absolute right-[max(0.75rem,env(safe-area-inset-right,0px))] top-1/2 -translate-y-1/2")}
            >
              <ChevronRight className="size-7" aria-hidden />
            </button>
          </div>

          <div className="flex min-h-12 items-center justify-between gap-3 px-4 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom,0px))]">
            {/* Read out on every step: ‹ › alone said nothing about where you are. */}
            <p className="min-w-0 text-sm tabular-nums text-white/70" aria-live="polite" aria-atomic data-testid="photo-viewer-position">
              {playing ? `${position} · ${t("slideshowRunning")}` : position}
            </p>
            {canDelete && photo && (
              <button
                type="button"
                onClick={() => {
                  setPlaying(false);
                  setConfirming(true);
                }}
                data-testid="photo-viewer-delete"
                className={cn(disc, "gap-2 px-4")}
              >
                <Trash2 className="size-5" aria-hidden />
                <span className="text-sm font-medium">{t("delete")}</span>
              </button>
            )}
          </div>

          {canDelete && (
            <ConfirmDialog
              open={confirming}
              onOpenChange={(open) => !deleting && setConfirming(open)}
              title={t("deleteTitle")}
              description={t("deleteBody")}
              confirmLabel={t("delete")}
              destructive
              keepOpenOnConfirm
              pending={deleting}
              confirmTestId="photo-viewer-delete-confirm"
              onConfirm={() => {
                if (!photo) return;
                setDeleting(true);
                onDelete(photo)
                  .then(() => {
                    toast.success(t("deleted"));
                    setConfirming(false);
                  })
                  .catch(() => toast.error(t("deleteFailed")))
                  .finally(() => setDeleting(false));
              }}
            />
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
