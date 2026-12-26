/**
 * Which build this code belongs to: the name sw.js carries (its CACHE_NAME,
 * stamped per image build by scripts/stamp-sw.sh), inlined by next.config.mjs
 * into the browser's bundle and the server's alike.
 *
 * The server sends its own over the live-update stream, which reconnects on
 * every deploy. A page that hears a name other than its own is running the
 * previous build — the only way a wall screen that never leaves Home learns
 * of an update.
 */
export const BUILD_ID = process.env.APP_BUILD_ID ?? "";

/** Whether the server's build is another one than this page's. Unknown on either side is not. */
export function isOtherBuild(server: string | null | undefined, own: string = BUILD_ID): boolean {
  return !!server && !!own && server !== own;
}

/**
 * Whether the page should be reloaded for a new build.
 *
 * A service worker that is waiting is the usual sign. When the server is
 * known to run another build and the browser has looked for its worker
 * (`checked`), a page without one (plain http, a worker that failed to
 * install) is out of date too; while the new worker is still installing,
 * wait for it, so that the reload lands on it.
 */
export function updateReady(s: { waiting: boolean; installing: boolean; otherBuild: boolean; checked: boolean }): boolean {
  return s.waiting || (s.otherBuild && s.checked && !s.installing);
}
