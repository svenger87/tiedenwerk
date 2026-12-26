import { LOCALES } from "@/i18n/locales";
import { albumMatchesMonth } from "@/lib/month-names";

/**
 * This month's album for "Automatic": the one place Settings → Photos and the
 * screensaver both ask, so the album Settings names is the one shown.
 *
 * "Wallpaper <month>" first ("Wallpaper Dezember", "Wallpaper 12"). Otherwise
 * an album whose name has the month and the year: "2026-12", or "December
 * 2026" in any language the app speaks. Without the word Wallpaper the year
 * is needed, or "Mallorca im Mai" would be every May's album.
 */
export function monthAlbum<T extends { name: string }>(albums: T[] | undefined, now: Date = new Date()): T | undefined {
  const wallpaper = albums?.find(
    (album) => album.name.toLowerCase().includes("wallpaper") && albumMatchesMonth(album.name, now),
  );
  if (wallpaper) return wallpaper;

  const patterns = [
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`,
    ...LOCALES.map((l) => now.toLocaleDateString(l.bcp47, { month: "long", year: "numeric" }).toLowerCase()),
  ];
  return albums?.find((album) => patterns.some((pattern) => album.name.toLowerCase().includes(pattern)));
}

/**
 * The Immich album the screensaver shows.
 *
 * Settings → Photos offers "Album for screensaver": an album picked by name,
 * or Automatic, which means this month's album. The screensaver used to look
 * only for the Wallpaper album and never read the choice at all, so a picked
 * album showed nothing unless a Wallpaper album for the month also happened
 * to exist (#536). The dashboard widget, which lets the server read the
 * setting, showed the picked album all along.
 */
export function screensaverAlbumId(
  selectedAlbum: string | undefined | null,
  albums: { id: string; name: string }[] | undefined,
  now: Date = new Date(),
): string | undefined {
  return selectedAlbum || monthAlbum(albums, now)?.id;
}
