/**
 * How old a weather reading is, and what that means for a screen.
 *
 * A failed refresh does not reach the browser as an error: Next's data cache
 * keeps answering with the last good copy (lib/weather-provider.ts). So
 * /api/weather says how old the reading is, by the server's clock, useWeather
 * turns that into a time on the screen's own clock (`updatedAt`), and these
 * limits decide from it. So a screen whose clock is wrong is not misled.
 *
 * In normal running a reading is at most about 20 minutes old: the server's
 * copy is good for 10, and a screen asks every 10.
 */

/** Older than this, the refreshes are failing: the card says from when the reading is. */
export const WEATHER_OLD_MS = 45 * 60_000;

/** Older than this, it is no longer "now": no snow, rain or storm on screen, and no reading on the screensaver. */
export const WEATHER_EXPIRED_MS = 2 * 60 * 60_000;

/** How often a screen asks: as often as the server's copy changes, and every minute while the reading is old. */
export const WEATHER_POLL_MS = 10 * 60_000;
export const WEATHER_POLL_OLD_MS = 60_000;
/** With a station of the family's own, which the server asks once a minute at most. */
export const WEATHER_POLL_STATION_MS = 2 * 60_000;

type Dated = { updatedAt?: number; station?: unknown; missing?: string } | null | undefined;

const olderThan = (weather: Dated, now: number, ms: number) =>
  typeof weather?.updatedAt === "number" && now - weather.updatedAt > ms;

export const weatherOld = (weather: Dated, now: number) => olderThan(weather, now, WEATHER_OLD_MS);
export const weatherExpired = (weather: Dated, now: number) => olderThan(weather, now, WEATHER_EXPIRED_MS);

/**
 * The first answer after a quiet spell is the server's old copy, with a new
 * one fetched behind it: asking again a minute later gets that one, instead
 * of showing last night's weather for another ten minutes. Beside a station
 * that old copy is left out, and the service counts as unreachable.
 */
export const weatherPollMs = (weather: Dated, now: number) =>
  weatherOld(weather, now) || weather?.missing === "unreachable" ? WEATHER_POLL_OLD_MS : weather?.station ? WEATHER_POLL_STATION_MS : WEATHER_POLL_MS;
