import { isNewerVersion } from "@/lib/version-order";

/**
 * Which version of the desktop app a device runs, kept in the device row's
 * `user_agent`: the browser engine's own text and, behind it,
 * ` TiedenwerkDesktop/1.52.0`. The page writes it (DesktopBridgeProvider),
 * because the app's webview sends the engine's user agent and signing in
 * stores only that.
 */
const PRODUCT = / TiedenwerkDesktop\/([0-9][0-9A-Za-z.+-]{0,39})$/;

export function desktopAppVersion(userAgent: string | null | undefined): string | null {
  return userAgent?.match(PRODUCT)?.[1] ?? null;
}

/** The user agent to store for a device running the app at `version`. */
export function withDesktopAppVersion(engine: string, version: string): string {
  return `${engine.replace(PRODUCT, "")} TiedenwerkDesktop/${version}`;
}

/**
 * The newer release a device's app does not have yet, or null: none known, or
 * the app is up to date. `latest` is the newest stable release's tag, the one
 * the app itself updates to.
 */
export function missedDesktopRelease(app: string, latest: string | null | undefined): string | null {
  return latest && isNewerVersion(latest, app) ? latest.replace(/^v/i, "") : null;
}
