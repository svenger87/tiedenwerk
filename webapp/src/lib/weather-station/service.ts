/**
 * What a family's station says now. The one reader behind the screens, the
 * settings page and the assistants, so a station is asked once a minute per
 * family however many of them there are. Server only.
 *
 * - An answer, a failure too, is kept READ_EVERY_MS. Callers that arrive
 *   while the station is being asked wait for that answer.
 * - A failed driver, or a measurement older than QUIET_AFTER_MS, is a quiet
 *   station: the weather service's values are shown again.
 * - Names and switches are applied outside this cache (merge.ts), so changing
 *   them asks nobody.
 *
 * On globalThis, like the snapshot of Home Assistant: every route bundle
 * shares it.
 */

import { logApiError } from "@/lib/api-error";
import { familyMidnight, familyTimeZone } from "@/lib/family-time";
import { checkReading, hasValues } from "./check";
import type { StationSetting } from "./config";
import { addToHistory, HISTORY_EVERY_MS, HISTORY_KEEP_MS, lastInHistory, pruneHistory, readHistory } from "./history";
import type { StationNow } from "./merge";
import { loadStationSetting, stationConnection, type StationConnection } from "./store";
import { measuredToday, pressureChange, TREND_MS, TREND_SLACK_MS } from "./trend";
import { StationError, type StationProblem, type StationReading } from "./types";

export const READ_EVERY_MS = 60_000;
export const QUIET_AFTER_MS = 30 * 60_000;
/** A screen's weather waits for the station, so a maker that hangs is given up on. */
export const READ_TIMEOUT_MS = 10_000;

type Extras = Pick<Extract<StationNow, { quiet: false }>, "pressureChangeHpa" | "today">;
export type StationOutcome =
  | ({ problem: null; reading: StationReading } & Extras)
  | { problem: StationProblem; since: string | null };

interface Entry {
  /** The stored driver and config it was read with. */
  station: string;
  at: number;
  outcome?: StationOutcome;
  inflight?: Promise<StationOutcome>;
  /** The newest measurement there was, whatever became of it. */
  last?: string;
  savedAt: number;
}

const g = globalThis as { __tiedenwerkStations?: Map<string, Entry> };
const cache: Map<string, Entry> = (g.__tiedenwerkStations ??= new Map());

/** After the station was changed or removed. An answer still on its way goes nowhere. */
export const forgetStation = (familyId: string): void => void cache.delete(familyId);

/** Asks the station once, past every cache. Throws StationError, for whatever goes wrong. */
export async function askStation(familyId: string, station: StationConnection, now: () => number = Date.now): Promise<StationReading> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StationError("unreachable")), READ_TIMEOUT_MS);
  });
  try {
    const answer = await Promise.race([station.driver.read(station.config, station.stationId, { familyId, now }), late]);
    const reading = checkReading(answer, now());
    if (!reading || !hasValues(reading)) throw new StationError("no_values");
    return reading;
  } catch (err) {
    // The maker's own text can hold the address with the key in it.
    throw err instanceof StationError ? err : new StationError("unreachable");
  } finally {
    clearTimeout(timer);
  }
}

async function extras(familyId: string, reading: StationReading, now: number): Promise<Extras> {
  const at = Date.parse(reading.measuredAt);
  const dayStart = familyMidnight(new Date(now), await familyTimeZone(familyId)).getTime();
  const rows = await readHistory(familyId, Math.max(now - HISTORY_KEEP_MS, Math.min(dayStart, at - TREND_MS - TREND_SLACK_MS)));
  return {
    pressureChangeHpa: reading.pressureHpa === undefined ? null : pressureChange(reading.pressureHpa, at, rows),
    // Just after midnight the newest measurement can still be yesterday's.
    today: reading.temperatureC === undefined || at < dayStart ? null : measuredToday(reading.temperatureC, at, dayStart, rows),
  };
}

async function read(familyId: string, setting: StationSetting, entry: Entry, now: () => number): Promise<StationOutcome> {
  // What the history adds is an extra: without the database the values are shown all the same.
  const extra = <T>(work: Promise<T>, without: T) =>
    work.catch(async (err) => {
      await logApiError("weather station", err);
      return without;
    });
  const quiet = async (problem: StationProblem): Promise<StationOutcome> =>
    ({ problem, since: entry.last ?? (await extra(lastInHistory(familyId), null)) });

  const station = await extra(stationConnection(familyId, setting), undefined);
  let reading: StationReading;
  try {
    // Null: its keys were not entered for it, after a restore for example. Undefined: they could not be read.
    if (!station) throw new StationError(station === null ? "refused" : "unreachable");
    reading = await askStation(familyId, station, now);
  } catch (err) {
    return quiet(err instanceof StationError ? err.problem : "unreachable");
  }
  if (!entry.last || reading.measuredAt > entry.last) entry.last = reading.measuredAt;
  if (now() - Date.parse(reading.measuredAt) > QUIET_AFTER_MS) return quiet("old");

  // Not for a station that was changed while it was being asked.
  if (cache.get(familyId) === entry && now() - entry.savedAt >= HISTORY_EVERY_MS) {
    entry.savedAt = now();
    await extra(addToHistory(familyId, reading).then(() => pruneHistory(familyId, now())), undefined);
  }
  return { problem: null, reading, ...(await extra(extras(familyId, reading, now()), { pressureChangeHpa: null, today: null })) };
}

/** The station's answer, at most READ_EVERY_MS old. Never throws. */
export function stationOutcome(familyId: string, setting: StationSetting, now: () => number = Date.now): Promise<StationOutcome> {
  const station = JSON.stringify([setting.driver, setting.config]);
  let entry = cache.get(familyId);
  if (!entry || entry.station !== station) {
    entry = { station, at: 0, savedAt: 0 };
    cache.set(familyId, entry);
  }
  const current = entry;
  if (current.inflight) return current.inflight;
  if (current.outcome && now() - current.at < READ_EVERY_MS) {
    const { outcome } = current;
    // It can pass the limit while it is kept.
    if (outcome.problem === null && now() - Date.parse(outcome.reading.measuredAt) > QUIET_AFTER_MS)
      return Promise.resolve({ problem: "old", since: outcome.reading.measuredAt });
    return Promise.resolve(outcome);
  }
  current.inflight = read(familyId, setting, current, now)
    .then((outcome) => {
      current.outcome = outcome;
      current.at = now();
      return outcome;
    })
    .finally(() => {
      current.inflight = undefined;
    });
  return current.inflight;
}

export function toStationNow(setting: StationSetting, outcome: StationOutcome): StationNow {
  const about = { ...(setting.name ? { name: setting.name } : {}), choices: setting.sensors };
  if (outcome.problem !== null) return { ...about, quiet: true, since: outcome.since };
  const { reading, pressureChangeHpa, today } = outcome;
  return { ...about, quiet: false, reading, pressureChangeHpa, today };
}

/** The family's station now; null without one. Never throws: the weather is shown without it. */
export async function familyStation(familyId: string, now: () => number = Date.now): Promise<StationNow | null> {
  try {
    const setting = await loadStationSetting(familyId);
    return setting && toStationNow(setting, await stationOutcome(familyId, setting, now));
  } catch (err) {
    await logApiError("weather station", err);
    return null;
  }
}
