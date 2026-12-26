"use client";

import { useSyncExternalStore } from "react";
import { CHECK_MS, createServerClock, offsetFromDateHeader } from "@/lib/server-clock";

/**
 * How far this browser's clock is from the server's, in milliseconds.
 *
 * `started_at` comes from the server and the countdown from the browser, so a
 * panel two minutes fast would end its timers two minutes early. Every
 * response carries a Date header, so measuring costs a HEAD request rather
 * than an endpoint.
 *
 * One clock for the page, shared by every caller; when it is measured again is
 * createServerClock's (lib/server-clock.ts). Until the first answer, and when
 * there is none, the offset is 0: use the browser's clock.
 */
const clock = createServerClock({
  measure: async () => {
    const res = await fetch("/api/health", { method: "HEAD" });
    return offsetFromDateHeader(res.headers.get("date"), new Date());
  },
  now: () => Date.now(),
  monotonic: () => performance.now(),
});

let users = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const check = () => void clock.check();

function subscribe(listener: () => void): () => void {
  const unsubscribe = clock.subscribe(listener);
  if (users++ === 0) {
    check();
    timer = setInterval(check, CHECK_MS);
    // A screen that slept, or a tab whose timers were held back.
    document.addEventListener("visibilitychange", check);
  }
  return () => {
    unsubscribe();
    if (--users > 0) return;
    clearInterval(timer);
    document.removeEventListener("visibilitychange", check);
  };
}

export function useServerClockOffset(): number {
  return useSyncExternalStore(subscribe, clock.offset, () => 0);
}
