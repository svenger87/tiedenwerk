/**
 * When a screen counts as idle, for the screensaver (hooks/use-idle-timeout.ts).
 *
 * A presence sensor does not report continuously. The sensor scripts
 * (kiosk/ and hardware/presence-sensor.py) and the desktop app's radar
 * (desktop/src-tauri/src/radar.rs) send a change at once and the same state
 * again every 15 s (#737). /api/presence called a report older than 10 s
 * stale, so for five seconds of every fifteen the screen had no sensor and
 * fell back to its idle timer, and every switch between the two started both
 * countdowns from zero: the 30 s "nobody there" wait and the minutes-long
 * idle timeout each restarted every 15 s, and neither ever ran out (#888).
 *
 * So the countdown is measured from one moment that survives those switches:
 * the last sign of somebody, which is the last touch, click or key, or the
 * last time the sensor said somebody was there. Whichever wait applies is
 * counted from that moment, not from when the wait was last set up.
 *
 * And once idle, a screen stays idle until there is a new sign of somebody.
 * The sensor going quiet, one failed poll or a server restart (presence is
 * kept in memory) says nothing about the room, so it must not take the
 * screensaver down and show the dashboard to nobody until the idle timeout
 * runs out again.
 */

/** How old a sensor's last report may be before the screen stops trusting it. */
export const PRESENCE_STALE_MS = 45_000;

export interface IdleInput {
  now: number;
  /** When (ms, the same clock as `now`) the last touch, click or key was, or the sensor last saw somebody. */
  lastSomebody: number;
  /** A sensor is set up for this screen and its last report is not stale. */
  sensorLive: boolean;
  /** What that report says. */
  detected: boolean;
  /** The idle timeout in ms; not finite or not above 0 means "Screensaver: off". */
  timeout: number;
  /** The wait after the sensor stops seeing somebody, in ms; 0 or less is at once. */
  presenceTimeout: number;
  /** When (same clock) the screen went idle, while it is; null while it is awake. */
  idleSince?: number | null;
}

export interface IdleState {
  idle: boolean;
  /** In how many ms the answer changes if nothing else happens; null when it does not. */
  recheckIn: number | null;
}

export function idleState({ now, lastSomebody, sensorLive, detected, timeout, presenceTimeout, idleSince = null }: IdleInput): IdleState {
  let wait: number;
  if (sensorLive) {
    if (detected) return { idle: false, recheckIn: null };
    wait = Math.max(0, presenceTimeout);
  } else {
    // "Screensaver: off" wakes the screen, idle or not.
    if (!Number.isFinite(timeout) || timeout <= 0) return { idle: false, recheckIn: null };
    wait = timeout;
  }
  // Idle already, and nobody since: it stays so, whichever wait applies now.
  if (idleSince !== null && lastSomebody <= idleSince) return { idle: true, recheckIn: null };
  const left = wait - (now - lastSomebody);
  return left <= 0 ? { idle: true, recheckIn: null } : { idle: false, recheckIn: left };
}
