/**
 * The family's Immich albums, read by the server, and why not when they
 * can't be. Behind both /api/immich/albums and the connection test in
 * Settings → Photos: reading the albums is the cheapest request that proves
 * the address, the key and the permission in one go. Immich's own
 * /api/server/ping answers without looking at the key.
 */

export interface ImmichAlbumSummary {
  id: string;
  name: string;
  assetCount: number;
  thumbnailId: string | null;
  shared: boolean;
}

/**
 * - wrong_key: Immich refused the key (401), or it holds a character no request can carry
 * - no_permission: a valid key that may not read albums (403)
 * - not_immich: something answered, but not as Immich does; or no web address
 * - unreachable: no answer, or Immich itself failed
 */
export const IMMICH_FAILURES = ["wrong_key", "no_permission", "not_immich", "unreachable"] as const;
export type ImmichFailure = (typeof IMMICH_FAILURES)[number];

export type ImmichAlbumsResult =
  | { ok: true; albums: ImmichAlbumSummary[] }
  | { ok: false; reason: ImmichFailure };

/** The failure a route's reply names, or "unreachable" for one it doesn't. */
export function immichFailure(body: unknown): ImmichFailure {
  const reason = body && typeof body === "object" ? (body as { reason?: unknown }).reason : undefined;
  return IMMICH_FAILURES.includes(reason as ImmichFailure) ? (reason as ImmichFailure) : "unreachable";
}

/** Thrown by the browser's hooks when a route names a failure. */
export class ImmichError extends Error {
  constructor(public readonly reason: ImmichFailure) {
    super(`immich: ${reason}`);
    this.name = "ImmichError";
  }
}

interface RawAlbum {
  id: string;
  albumName: string;
  albumThumbnailAssetId: string | null;
  assetCount: number;
  shared: boolean;
}

const TIMEOUT_MS = 15_000;

export async function readImmichAlbums(
  baseUrl: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ImmichAlbumsResult> {
  if (!/^https?:\/\//i.test(baseUrl) || !URL.canParse(baseUrl)) return { ok: false, reason: "not_immich" };

  const headers = new Headers({ Accept: "application/json" });
  try {
    headers.set("x-api-key", apiKey);
  } catch {
    // For example a key copied with the "…" that stood for the rest of it.
    return { ok: false, reason: "wrong_key" };
  }

  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/api/albums`, {
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    console.error("Immich: the server could not be reached:", err);
    return { ok: false, reason: "unreachable" };
  }

  if (!response.ok) {
    console.error(`Immich: the albums could not be read (HTTP ${response.status})`);
    await response.body?.cancel().catch(() => {});
    if (response.status === 401) return { ok: false, reason: "wrong_key" };
    if (response.status === 403) return { ok: false, reason: "no_permission" };
    return { ok: false, reason: response.status >= 500 ? "unreachable" : "not_immich" };
  }

  // Another web server's start page answers any path with 200 and HTML.
  const body: unknown = await response.json().catch(() => null);
  if (!Array.isArray(body) || body.some((a) => typeof a?.id !== "string" || typeof a?.albumName !== "string")) {
    console.error("Immich: the address answered, but not with a list of albums");
    return { ok: false, reason: "not_immich" };
  }

  return {
    ok: true,
    albums: (body as RawAlbum[]).map((album) => ({
      id: album.id,
      name: album.albumName,
      assetCount: album.assetCount,
      thumbnailId: album.albumThumbnailAssetId,
      shared: album.shared,
    })),
  };
}
