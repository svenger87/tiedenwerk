/**
 * Per-day energy from the recorder's raw history, for a sensor Home Assistant
 * keeps no long-term statistics for (no `state_class`). Separate from
 * `fetchHaStatistics`, whose one-period-per-range output the assistant relies
 * on. Server-only.
 */

import { HomeUpstreamError } from "@/lib/home/errors";
import { haUrl, readJsonAtMost } from "@/lib/home/ha-client";
import { HaStatisticsError } from "@/lib/home/ha-statistics";
import { toKWh } from "@/plugins/energy/model";

export interface Sample {
  t: number;
  value: number;
}

/**
 * Growth of a counter per bucket. `edges` are the bucket starts (ascending);
 * the last bucket ends at the last sample. Growth follows Home Assistant's
 * `total_increasing` rule: a fall of more than 10% is a reset (the new value
 * counts, in the sample's own bucket), a smaller fall counts nothing — so a
 * step never goes negative, and it affects only the bucket it falls in.
 *
 * A rise between two samples that straddle a bucket edge is split at the edge,
 * in proportion to the time on each side (the counter is assumed to have
 * grown evenly in between), rather than credited whole to the later bucket:
 * a counter that reports every few hours showed the night's solar yield, or
 * the evening's import, on the wrong day. A step from before the first edge
 * only serves as the reference and goes to the first bucket whole, as its
 * sample's time says nothing about when it began.
 */
export function bucketedGrowth(samples: readonly Sample[], edges: readonly number[]): number[] {
  const growth = edges.map(() => 0);
  const bucketOf = (t: number): number => {
    let idx = -1;
    for (let i = 0; i < edges.length; i++) if (t >= edges[i]) idx = i;
    return idx;
  };
  let prev: Sample | null = null;
  for (const s of samples) {
    if (prev !== null && s.t >= edges[0]) {
      const idx = bucketOf(s.t);
      if (idx >= 0) {
        if (s.value >= prev.value) {
          const rise = s.value - prev.value;
          const from = bucketOf(prev.t);
          if (from >= 0 && from < idx && s.t > prev.t) {
            for (let i = from; i <= idx; i++) {
              const lo = Math.max(prev.t, edges[i]);
              const hi = i === idx ? s.t : edges[i + 1];
              growth[i] += (rise * (hi - lo)) / (s.t - prev.t);
            }
          } else growth[idx] += rise;
        } else if (s.value < 0.9 * prev.value) growth[idx] += s.value;
        // A small dip counts nothing and keeps the reference value, so the
        // recovery is not counted a second time; the reference moves to the
        // dip's time, as the counter had not risen above it before then (a
        // recovery is not spread back over the time before the dip).
        else {
          prev = { t: s.t, value: prev.value };
          continue;
        }
      }
    }
    prev = s;
  }
  return growth;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export interface BucketedHistoryRequest {
  base: URL;
  token: string;
  ids: readonly string[];
  startTime: string;
  endTime?: string;
  /** Bucket starts in epoch ms; every 24 h from `startTime` when absent. */
  edges?: readonly number[];
  fetch?: typeof fetch;
}

export interface BucketOut {
  start: number;
  end: number;
  /** `null` for a bucket with no data: not yet reached, or before the first sample. */
  change: number | null;
}

/** kWh per bucket for each id; an id without a numeric state is absent. */
export async function fetchBucketedHistory(req: BucketedHistoryRequest): Promise<Record<string, BucketOut[]>> {
  const doFetch = req.fetch ?? fetch;
  const startMs = Date.parse(req.startTime);
  const endTime = req.endTime ?? new Date().toISOString();
  const edges = req.edges && req.edges.length > 0
    ? [...req.edges]
    : Array.from({ length: Math.max(1, Math.ceil((Date.parse(endTime) - startMs) / 86_400_000)) }, (_, i) => startMs + i * 86_400_000);

  const url = haUrl(req.base, `/api/history/period/${encodeURIComponent(req.startTime)}`);
  url.search = new URLSearchParams({ filter_entity_id: req.ids.join(","), end_time: endTime }).toString() + "&minimal_response";
  let response: Response;
  try {
    response = await doFetch(url, {
      headers: { Authorization: `Bearer ${req.token}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
      redirect: "follow",
    });
  } catch {
    throw new HaStatisticsError("connection", 0);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new HaStatisticsError("history", response.status);
  }
  const raw = await readJsonAtMost(response, Number.POSITIVE_INFINITY);
  if (!Array.isArray(raw)) throw new HomeUpstreamError("Home Assistant returned an unexpected answer");

  const wanted = new Set(req.ids);
  const out: Record<string, BucketOut[]> = {};
  for (const states of raw) {
    if (!Array.isArray(states) || !isObj(states[0])) continue;
    const id = states[0].entity_id;
    if (typeof id !== "string" || !wanted.has(id)) continue;
    const attrs = states[0].attributes;
    const unit = isObj(attrs) && typeof attrs.unit_of_measurement === "string" ? attrs.unit_of_measurement : null;
    const samples: Sample[] = [];
    for (const s of states) {
      if (!isObj(s)) continue;
      const v = typeof s.state === "string" && s.state.trim() !== "" ? Number(s.state) : NaN;
      const t = Date.parse(String(s.last_changed ?? s.last_updated ?? ""));
      if (Number.isFinite(v) && Number.isFinite(t)) samples.push({ t, value: v });
    }
    if (samples.length === 0) continue;
    const growth = bucketedGrowth(samples, edges);
    const now = Date.parse(endTime);
    const first = samples[0].t;
    out[id] = growth.map((g, i) => {
      const end = i + 1 < edges.length ? edges[i + 1] : now;
      // No data yet (edge at or after now), or none before the bucket ends.
      const noData = edges[i] >= now || end <= first;
      return { start: edges[i], end, change: noData ? null : toKWh(g, unit) };
    });
  }
  return out;
}
