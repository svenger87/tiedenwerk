"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { wakesScreen } from "@/lib/screensaver-gate";
import { idleState } from "@/lib/idle-state";

interface UseIdleTimeoutOptions {
  /** Idle timeout in milliseconds (default: 2 minutes) */
  timeout?: number;
  /** Whether presence is currently detected by sensor */
  presenceDetected?: boolean;
  /** Whether presence sensor is enabled for this device */
  presenceEnabled?: boolean;
  /** Timeout in milliseconds before going idle after no presence (default: 30s) */
  presenceTimeout?: number;
}

/**
 * Hook to detect user idle state for screensaver functionality
 * Supports both touch/mouse activity detection and presence sensor detection.
 * When it counts as idle is lib/idle-state.ts.
 */
export function useIdleTimeout({
  timeout = 120000,
  presenceDetected = false,
  presenceEnabled = false,
  presenceTimeout = 30000,
}: UseIdleTimeoutOptions = {}) {
  const [isIdle, setIsIdle] = useState(false);
  // The last sign of somebody (lib/idle-state.ts): a touch, click or key, or
  // the sensor seeing somebody. Both waits count from it, so a sensor that
  // goes stale between reports and comes back does not start them again.
  // On the monotonic clock: a wall clock jumps (a Pi has no RTC and sets its
  // clock from the network after boot), and a test may pin it.
  const lastSomebody = useRef<number | null>(null);
  // When the screen went idle (same clock), while it is: it stays idle until
  // a new sign of somebody, not merely because the sensor went quiet.
  const idleSince = useRef<number | null>(null);
  // Re-reads the state now; set by the effect below for the activity
  // listeners, which outlive a change of options.
  const evaluate = useRef<() => void>(() => {});

  const resetTimer = useCallback(() => {
    lastSomebody.current = performance.now();
    idleSince.current = null;
    evaluate.current();
  }, []);

  // What follows from the settings and the sensor alone is set during render:
  // presence wakes the screen at once, its absence with no grace period puts
  // it to sleep at once, and "Screensaver: off" (a non-finite timeout, see
  // below) keeps it awake.
  if (presenceEnabled) {
    if (presenceDetected && isIdle) setIsIdle(false);
    else if (!presenceDetected && presenceTimeout <= 0 && !isIdle) setIsIdle(true);
  } else if ((!Number.isFinite(timeout) || timeout <= 0) && isIdle) {
    setIsIdle(false);
  }

  // One countdown, to whichever wait applies now: the sensor's while it
  // reports, the idle timeout otherwise. A change of either (the sensor going
  // stale, a report, a setting) only re-reads it from `lastSomebody`.
  //
  // "Screensaver: off" arrives as a non-finite timeout, and setTimeout does
  // NOT treat that as "never": the delay goes through ToInt32, and
  // ToInt32(Infinity) is 0, which once showed the screensaver at once and
  // left the display stuck behind it. idleState returns no recheck for it,
  // so no timer is set at all.
  useEffect(() => {
    lastSomebody.current ??= performance.now();
    const sensorSeesSomebody = presenceEnabled && presenceDetected;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      clearTimeout(timer);
      const now = performance.now();
      if (sensorSeesSomebody) lastSomebody.current = now;
      const state = idleState({
        now,
        lastSomebody: lastSomebody.current ?? now,
        sensorLive: presenceEnabled,
        detected: presenceDetected,
        timeout,
        presenceTimeout,
        idleSince: idleSince.current,
      });
      idleSince.current = state.idle ? (idleSince.current ?? now) : null;
      setIsIdle(state.idle);
      if (state.recheckIn !== null) timer = setTimeout(run, state.recheckIn);
    };
    evaluate.current = run;
    // Read on the next task, not in the effect itself: the cases that must
    // apply at once are set during render above.
    timer = setTimeout(run, 0);
    return () => {
      clearTimeout(timer);
      evaluate.current = () => {};
      // Seen until now: the sensor said somebody was there up to this change.
      if (sensorSeesSomebody) lastSomebody.current = performance.now();
    };
  }, [presenceDetected, presenceEnabled, presenceTimeout, timeout]);

  // Touches, clicks and keys. They count with a sensor too: somebody at the
  // screen is somebody there, and a tap on the screensaver's "touch to
  // unlock" now does that while the sensor still says nobody.
  useEffect(() => {
    const handleActivity = (e: Event) => {
      // Not while a modal is open, nor from a data-no-wake element (wakesScreen).
      if (!wakesScreen(e)) return;
      // A sign of somebody: it ends an idle spell, even in the same millisecond.
      lastSomebody.current = performance.now();
      idleSince.current = null;
      evaluate.current();
    };

    // Activity listeners
    const events = ["mousemove", "mousedown", "keydown", "touchstart", "scroll"];
    events.forEach((event) => {
      window.addEventListener(event, handleActivity, { passive: true });
    });

    // A tap inside a frame (a Home Assistant dashboard tab) is an event in the
    // frame's own document and never reaches this window. The one trace it
    // leaves here is this window losing focus to the frame, so that counts.
    // Further taps in the same frame leave none, which is why a long stay in a
    // dashboard tab can still end in the screensaver.
    let disposed = false;
    const handleBlur = (e: Event) => {
      // Where focus went is settled by the next task, not always during blur.
      setTimeout(() => {
        if (!disposed && document.activeElement instanceof HTMLIFrameElement) handleActivity(e);
      }, 0);
    };
    window.addEventListener("blur", handleBlur);

    return () => {
      disposed = true;
      events.forEach((event) => {
        window.removeEventListener(event, handleActivity);
      });
      window.removeEventListener("blur", handleBlur);
    };
  }, []);

  return { isIdle, resetTimer };
}
