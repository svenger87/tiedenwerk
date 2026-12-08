/**
 * A live smoke, leak, gas or CO alarm switches a wall screen's display on, at
 * night too (the desktop app's display.rs). Without it a 3 am alarm would
 * render on a dark panel: the night rules and presence switch the display off,
 * and only a touch would wake it.
 *
 * The page holds the display with the bridge's `alert(true)` while the safety
 * banner or its all clear is up, and says `alert(false)` when it is over. The
 * app keeps the display on for a lease (ALERT_LEASE in display.rs, 90 s) from
 * each `alert(true)`, so the page renews it every DESKTOP_ALERT_RENEW_MS. A
 * page that dies mid-alarm cannot keep the display on all night: the lease
 * runs out and the night rules return. The app's watchdog reloads a dead page,
 * and the reloaded page asks again if the alarm is still going.
 *
 * Only an app whose hello lists DESKTOP_ALERT_CAPABILITY is asked. An older
 * app keeps its own rules.
 */

export const DESKTOP_ALERT_CAPABILITY = "alert";
/** A third of the app's 90 s lease: two renewals can go missing. */
export const DESKTOP_ALERT_RENEW_MS = 30_000;

export function supportsDesktopAlert(hello: { capabilities?: unknown } | null | undefined): boolean {
  return Array.isArray(hello?.capabilities) && hello.capabilities.includes(DESKTOP_ALERT_CAPABILITY);
}

interface Timers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
}

const realTimers: Timers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
};

/**
 * Sends `alert(true)` on the way on and renews it, `alert(false)` once on the
 * way off. `dispose` lets go of the display if it holds it. The app's refusals
 * are logged, not thrown: the lease is the safety net either way.
 */
export function desktopAlertSender(send: (active: boolean) => Promise<unknown>, timers: Timers = realTimers) {
  let renewing: unknown = null;
  const say = (active: boolean) => {
    send(active).catch((error: unknown) => console.error("desktop alert:", error));
  };
  const stop = () => {
    if (renewing === null) return false;
    timers.clearInterval(renewing);
    renewing = null;
    return true;
  };
  return {
    set(active: boolean) {
      if (active) {
        if (renewing !== null) return;
        say(true);
        renewing = timers.setInterval(() => say(true), DESKTOP_ALERT_RENEW_MS);
      } else if (stop()) {
        say(false);
      }
    },
    dispose() {
      if (stop()) say(false);
    },
  };
}
