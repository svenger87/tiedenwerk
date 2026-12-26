/**
 * What the media artwork route (api/media-players/[id]/artwork) fetches from
 * Home Assistant, and what it passes on.
 */

/**
 * Where Home Assistant serves pictures: a player's or an image entity's
 * picture, a camera's still, uploaded images, brand logos, and its static
 * folders, which need no login.
 */
const ARTWORK_PATHS = [
  "/api/media_player_proxy/",
  "/api/image_proxy/",
  "/api/image/serve/",
  "/api/camera_proxy/",
  "/api/brands/",
  "/local/",
  "/hacsfiles/",
  "/static/",
];

/**
 * Whether a resolved URL's path is one of those. `new URL` has already
 * resolved plain `..` segments; an encoded one (`..%2f`) stays in the path,
 * and a proxy in front of Home Assistant may decode it, so it is refused.
 */
export function isArtworkPath(pathname: string): boolean {
  if (!ARTWORK_PATHS.some((prefix) => pathname.startsWith(prefix))) return false;
  let path = pathname;
  // Twice: browse thumbnails carry ids that are encoded inside the path.
  for (let i = 0; i < 2; i++) {
    try {
      path = decodeURIComponent(path);
    } catch {
      break;
    }
    if (path.split(/[/\\]/).includes("..")) return false;
  }
  return true;
}

/** The raster format of some bytes by their signature, or null. */
function rasterType(bytes: Uint8Array): string | null {
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("GIF8")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
  if (head.slice(4) === "ftypavif") return "image/avif";
  return null;
}

/**
 * The picture in an answer from Home Assistant, or null when it is not one.
 *
 * SVG is not passed on: it is a document that can carry script. Home
 * Assistant labels a player's artwork with whatever the player said, or as
 * application/octet-stream when it said nothing; then the bytes decide.
 */
export async function artworkBody(
  upstream: Response,
): Promise<{ type: string; body: BodyInit | null } | null> {
  const type = (upstream.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type.startsWith("image/") && !type.startsWith("image/svg")) return { type, body: upstream.body };
  if (type === "" || type === "application/octet-stream" || type === "binary/octet-stream") {
    const bytes = new Uint8Array(await upstream.arrayBuffer());
    const found = rasterType(bytes);
    return found ? { type: found, body: bytes } : null;
  }
  await upstream.body?.cancel().catch(() => undefined);
  return null;
}
