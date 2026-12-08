/**
 * Long-term statistics over Home Assistant's WebSocket API.
 *
 * `GET /api/history/statistics` does not exist on a stock Home Assistant; the
 * recorder's long-term statistics are served by the WebSocket command
 * `recorder/statistics_during_period`. That is what makes a week, a month or
 * a year of energy one small answer — a bucket per day or month — instead of
 * every state of every counter. Server-only (it opens a socket).
 */

import { haWebSocketCommand } from "@/lib/ha-websocket";
import { HaStatisticsError } from "@/lib/home/ha-statistics";
import { fetchBucketedHistory } from "@/lib/ha/statistics-history";
import type { StatisticsPeriod } from "@/types/home-assistant";

export type StatisticsBucketPeriod = "5minute" | "hour" | "day" | "week" | "month";
export type StatisticsType = "change" | "mean" | "max" | "state" | "sum";

export const STATISTICS_PERIODS: readonly string[] = ["5minute", "hour", "day", "week", "month"];

export interface StatisticsBucket {
  /** Epoch milliseconds, as Home Assistant's socket reports it. */
  start: number;
  end: number;
  change?: number | null;
  mean?: number | null;
}

export interface StatisticsDuringPeriodRequest {
  base: URL;
  token: string;
  ids: string[];
  start: string;
  end?: string;
  period: StatisticsBucketPeriod;
  types: StatisticsType[];
  units?: { energy?: "kWh"; power?: "W" };
  command?: typeof haWebSocketCommand;
}

/** `GET /api/homeassistant/statistics?units=energy:kWh` → the units object, or undefined. */
export function parseUnits(value: string | null): { energy?: "kWh"; power?: "W" } | undefined {
  if (!value) return undefined;
  const units: { energy?: "kWh"; power?: "W" } = {};
  for (const part of value.split(",")) {
    const [kind, unit] = part.split(":");
    if (kind === "energy" && unit === "kWh") units.energy = "kWh";
    else if (kind === "power" && unit === "W") units.power = "W";
  }
  return units.energy || units.power ? units : undefined;
}

/**
 * One `recorder/statistics_during_period` call for all `ids`. Ids Home
 * Assistant has no statistics for (no `state_class`) are simply absent from the
 * answer. Throws `HaStatisticsError` on any failure so a caller can fall back.
 */
export async function fetchStatisticsDuringPeriod(
  req: StatisticsDuringPeriodRequest,
): Promise<Record<string, StatisticsBucket[]>> {
  const command = req.command ?? haWebSocketCommand;
  const message: Record<string, unknown> = {
    type: "recorder/statistics_during_period",
    statistic_ids: req.ids,
    start_time: req.start,
    period: req.period,
    types: req.types,
  };
  if (req.end) message.end_time = req.end;
  if (req.units) message.units = req.units;

  let raw: unknown;
  try {
    raw = await command<unknown>(req.base.toString(), req.token, message, 15_000);
  } catch {
    throw new HaStatisticsError("connection", 0);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new HaStatisticsError("statistics", 0);
  }

  const wanted = new Set(req.ids);
  const out: Record<string, StatisticsBucket[]> = {};
  for (const [id, buckets] of Object.entries(raw as Record<string, unknown>)) {
    if (!wanted.has(id) || !Array.isArray(buckets)) continue;
    out[id] = buckets
      .filter((b): b is Record<string, unknown> => typeof b === "object" && b !== null)
      .map((b) => ({
        start: toMs(b.start),
        end: toMs(b.end),
        change: typeof b.change === "number" ? b.change : (b.change as null | undefined),
        mean: typeof b.mean === "number" ? b.mean : (b.mean as null | undefined),
      }))
      .filter((b) => Number.isFinite(b.start));
  }
  return out;
}

function toMs(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") return Date.parse(value);
  return Number.NaN;
}

export interface CollectedStatistics {
  statistics: Record<string, Array<StatisticsPeriod | StatisticsBucket>>;
  /** "statistics" only when the socket answered for every id. */
  source: "statistics" | "history";
  /** Ids with no buckets at all: no long-term statistics, and no history to fall back on. */
  missing: string[];
}

export interface CollectRequest {
  base: URL;
  token: string;
  ids: string[];
  startTime: string;
  endTime?: string;
  period: string;
  units?: { energy?: "kWh"; power?: "W" };
  /** Bucket starts (epoch ms) for the per-day history fallback. */
  edges?: number[];
  ws?: typeof fetchStatisticsDuringPeriod;
  history?: typeof fetchBucketedHistory;
}

/**
 * The series path: the socket first, one call for everything. Ids it did not
 * return (a failed socket, or no `state_class`) are bucketed per day from raw
 * history in one more call — but only for `day`; a month-wide range never goes
 * to raw history, those ids come back in `missing`. Never a call per entity,
 * never a retry.
 */
export async function collectStatistics(req: CollectRequest): Promise<CollectedStatistics> {
  const ws = req.ws ?? fetchStatisticsDuringPeriod;
  const history = req.history ?? fetchBucketedHistory;

  let fromSocket: Record<string, StatisticsBucket[]> = {};
  let socketFailed = false;
  if (STATISTICS_PERIODS.includes(req.period)) {
    try {
      fromSocket = await ws({
        base: req.base,
        token: req.token,
        ids: req.ids,
        start: req.startTime,
        end: req.endTime,
        period: req.period as StatisticsBucketPeriod,
        types: ["change"],
        units: req.units,
      });
    } catch {
      fromSocket = {};
      socketFailed = true;
    }
  }

  const statistics: CollectedStatistics["statistics"] = {};
  const lacking: string[] = [];
  for (const id of req.ids) {
    const buckets = fromSocket[id];
    if (buckets && buckets.length > 0) statistics[id] = buckets;
    else lacking.push(id);
  }
  if (lacking.length === 0) return { statistics, source: "statistics", missing: [] };
  // A failed socket is an outage, not "no long-term statistics": only the day
  // view has a per-day history to fall back to.
  if (socketFailed && req.period !== "day") throw new HaStatisticsError("connection", 0);
  if (req.period !== "day") return { statistics, source: "statistics", missing: lacking };

  const rest = await history({
    base: req.base,
    token: req.token,
    ids: lacking,
    startTime: req.startTime,
    endTime: req.endTime,
    edges: req.edges,
  });
  Object.assign(statistics, rest);
  const missing = lacking.filter((id) => !rest[id]);
  return { statistics, source: Object.keys(rest).length > 0 ? "history" : "statistics", missing };
}
