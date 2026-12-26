/** The longest side asked of Unsplash: enough for a wall, not a 4K original for each photo. */
const MAX_SIDE = 2560;
const MIN_SIDE = 1080;

export interface UnsplashFrame {
  orientation: "portrait" | "landscape";
  width: number;
  height: number;
}

/**
 * The photo to ask Unsplash for, given the screen's size in device pixels:
 * its orientation, and the crop, in the screen's own shape. Without a usable
 * size, the upright 1080x1920 every screen used to get, which left a
 * landscape one two-thirds empty.
 */
export function unsplashFrame(width: number, height: number): UnsplashFrame {
  const usable = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
  // A sliver of a window is not a screen's shape either.
  if (!usable || Math.max(width / height, height / width) > 4) return { orientation: "portrait", width: 1080, height: 1920 };
  const long = Math.max(width, height);
  const scale = Math.min(MAX_SIDE, Math.max(MIN_SIDE, long)) / long;
  return {
    orientation: width > height ? "landscape" : "portrait",
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  };
}
