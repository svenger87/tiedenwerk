/**
 * How far this browser's clock is from the server's.
 *
 * A timer's `started_at` is written by the server; the countdown subtracts the
 * browser's `now` from it. A wall panel two minutes fast therefore ends its
 * timer two minutes early, and one correcting itself by NTP mid-count visibly
 * jumps.
 *
 * No endpoint is needed: every HTTP response carries a `Date` header, so the
 * offset comes from a request the app already makes. RFC-004 §3.1.
 */

/**
 * Milliseconds to ADD to this browser's clock to get the server's.
 *
 * `null` means "not measured" and is deliberately distinct from `0`, which
 * means "measured, and the clocks agree" — a caller must be able to tell the
 * difference before deciding whether to trust a countdown.
 */
export function offsetFromDateHeader(
  header: string | null,
  receivedAt: Date,
): number | null {
  if (!header) return null;
  const serverMs = Date.parse(header);
  if (!Number.isFinite(serverMs)) return null;
  return serverMs - receivedAt.getTime();
}

/** The server's idea of now, given this browser's. */
export function applyOffset(now: Date, offsetMs: number): Date {
  return new Date(now.getTime() + offsetMs);
}

/** How often a page that stays open for weeks asks the server again. */
export const REMEASURE_MS = 60 * 60 * 1000;
/** How often it looks whether its own clock was set, or a failed try is due again. */
export const CHECK_MS = 30 * 1000;
/** This browser's clock moved this much against the monotonic one: it was set, not running. */
const JUMP_MS = 2_000;
/** The Date header counts whole seconds, so a smaller difference is not a change. */
const SETTLED_MS = 1_500;

export interface ServerClockDeps {
  /** One measurement; null (or a rejection) when the server could not be asked. */
  measure: () => Promise<number | null>;
  /** This browser's clock, which can be set at any time. */
  now: () => number;
  /** A clock nobody sets: performance.now(). */
  monotonic: () => number;
}

/**
 * The offset, kept right for as long as the page is open, and one for every
 * caller: two of them disagreeing about the time is worse than both being
 * slightly wrong (the timer alarm could render underneath the screensaver it
 * is meant to hold off).
 *
 * A Raspberry Pi has no clock of its own and sets its time from the network
 * after boot, sometimes after the page has loaded. The offset measured before
 * is then wrong by the whole correction, so a clock that jumps is measured
 * against at the next check. A failed measurement keeps the last offset and
 * is tried again.
 */
export function createServerClock(deps: ServerClockDeps) {
  let offset = 0;
  // When the offset was measured, and how far apart the two clocks were then.
  let measured: { at: number; drift: number } | null = null;
  let running: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const drift = () => deps.now() - deps.monotonic();

  async function measure() {
    const next = await deps.measure().catch(() => null);
    if (next === null) return;
    const first = measured === null;
    measured = { at: deps.monotonic(), drift: drift() };
    if (!first && Math.abs(next - offset) < SETTLED_MS) return;
    if (next === offset) return;
    offset = next;
    for (const listener of listeners) listener();
  }

  return {
    offset: () => offset,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Measure if it is time to: never measured, an hour old, or the clock was set. */
    check(): Promise<void> {
      const due =
        measured === null ||
        deps.monotonic() - measured.at >= REMEASURE_MS ||
        Math.abs(drift() - measured.drift) >= JUMP_MS;
      if (due) running ??= measure().finally(() => { running = null; });
      return running ?? Promise.resolve();
    },
  };
}
