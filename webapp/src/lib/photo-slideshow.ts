/**
 * The viewer's "Slideshow": from the photo on screen, the next one every
 * so often, until somebody touches the screen.
 *
 * The interval is the screensaver's photo interval (Settings ->
 * Screensaver), so a family that chose "every 30 seconds" there gets the
 * same pace here without a second setting. Kept free of React and of the
 * real clock so e2e/photos-library-view.spec.ts can drive it.
 */

export interface SlideshowTimers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

/** Below this the photo has not finished fading in before it is gone again. */
export const MIN_SLIDESHOW_SECONDS = 3;

/** The screensaver's interval in seconds as milliseconds, never faster than the minimum. */
export function slideshowIntervalMs(seconds: number | null | undefined): number {
  const s = typeof seconds === "number" && Number.isFinite(seconds) ? seconds : 30;
  return Math.max(MIN_SLIDESHOW_SECONDS, s) * 1000;
}

export interface Slideshow {
  start: () => void;
  stop: () => void;
  readonly running: boolean;
}

/**
 * One timer at a time, re-armed after each step: a step that takes a while
 * (a photo still loading) never lets two advances pile up, and stop() always
 * leaves nothing behind.
 */
export function createSlideshow(
  intervalMs: number,
  onAdvance: () => void,
  timers: SlideshowTimers = {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
  },
): Slideshow {
  let handle: unknown = null;
  let running = false;

  const arm = () => {
    handle = timers.setTimeout(() => {
      handle = null;
      if (!running) return;
      onAdvance();
      if (running) arm();
    }, intervalMs);
  };

  return {
    start() {
      if (running) return;
      running = true;
      arm();
    },
    stop() {
      running = false;
      if (handle !== null) timers.clearTimeout(handle);
      handle = null;
    },
    get running() {
      return running;
    },
  };
}
