/**
 * Whether this device can reach its server, for the parts of the app that go
 * on working when it cannot (the shopping list).
 *
 * `navigator.onLine` only says that there is some network. A phone on mobile
 * data in the shop is online while a server that lives on the home network
 * is out of reach, and one bar of reception is online too. So a request that
 * nobody answered counts as well: it is reported here, and /api/health is
 * asked again, ever less often, until it answers.
 */

const CHECK_TIMEOUT_MS = 5_000;
const FIRST_RECHECK_MS = 3_000;
const SLOWEST_RECHECK_MS = 30_000;

let reachable = true;
let failedChecks = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let checking: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

function setReachable(next: boolean): void {
  if (reachable === next) return;
  reachable = next;
  for (const listener of listeners) listener();
}

function scheduleCheck(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  // Nobody is looking, or there is no network at all: "visible" and "online"
  // below ask again.
  if (reachable || listeners.size === 0 || hidden() || !navigator.onLine) return;
  timer = setTimeout(() => void checkServer(), Math.min(FIRST_RECHECK_MS * 2 ** failedChecks, SLOWEST_RECHECK_MS));
}

async function askHealth(): Promise<boolean> {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), CHECK_TIMEOUT_MS);
  try {
    const response = await fetch("/api/health", { cache: "no-store", signal: abort.signal });
    // The body too: a hotel network's sign-in page also answers 200.
    return response.ok && ((await response.json()) as { db?: boolean }).db === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

/** Ask the server now. Callers at the same moment share one request. */
export function checkServer(): Promise<boolean> {
  checking ??= askHealth()
    .then((ok) => {
      failedChecks = ok ? 0 : failedChecks + 1;
      setReachable(ok);
      return ok;
    })
    .finally(() => {
      checking = null;
      scheduleCheck();
    });
  return checking;
}

/** A request went out and nobody answered it. */
export function reportServerUnreachable(): void {
  if (reachable) failedChecks = 0;
  setReachable(false);
  if (!timer) scheduleCheck();
}

export function isServerReachable(): boolean {
  return reachable;
}

/** Whether a request is worth trying right now. */
export function canReachServer(): boolean {
  return reachable && (typeof navigator === "undefined" || navigator.onLine);
}

function recheckNow(): void {
  if (reachable || hidden()) return;
  failedChecks = 0;
  void checkServer();
}

export function subscribeServerConnection(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener("online", recheckNow);
    document.addEventListener("visibilitychange", recheckNow);
  }
  listeners.add(listener);
  scheduleCheck();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener("online", recheckNow);
    document.removeEventListener("visibilitychange", recheckNow);
    scheduleCheck();
  };
}
