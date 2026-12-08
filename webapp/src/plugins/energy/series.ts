/**
 * The energy page's bar series and chart lines: what the long-term
 * statistics become on screen. Pure, so the shaping is tested without a chart.
 */

import type { EnergyConfig } from "@/types/home-assistant";
import { toFamilyWall } from "@/lib/family-wall-time";
import { zonedWallTimeToUtc } from "@/lib/integration-event-input";

/** "yesterday" is two day buckets, yesterday and today: the figures' trend. */
export type SeriesRange = "yesterday" | "week" | "month" | "year";

export interface SeriesBucket {
  start: number;
  byId: Record<string, number | null>;
}

interface RawPeriod {
  start: number | string;
  change?: number | null;
}

/**
 * Bucket start times for the range containing `now`: yesterday and today, 7
 * days, the month's days, or 12 months. Each is the *family's* midnight
 * (`zone`, as useFamilyTimeZone gives it), not this device's: Home Assistant
 * counts its days in the household's zone, so a screen elsewhere would put
 * every bucket a day off. Without a zone (still loading) the device's own.
 */
export function bucketStarts(range: SeriesRange, now: Date, zone?: string): number[] {
  const wall = toFamilyWall(now, zone);
  const y = wall.getFullYear();
  const m = wall.getMonth();
  const d = wall.getDate();
  // Midnight of a calendar date (month and day may overflow), in the family's zone.
  const midnight = (yy: number, mm: number, dd: number): number =>
    zone ? zonedWallTimeToUtc(Date.UTC(yy, mm, dd) / 86_400_000, 0, zone).getTime() : new Date(yy, mm, dd).getTime();
  if (range === "yesterday") return [midnight(y, m, d - 1), midnight(y, m, d)];
  if (range === "year") return Array.from({ length: 12 }, (_, i) => midnight(y, i, 1));
  if (range === "month") {
    const days = new Date(y, m + 1, 0).getDate();
    return Array.from({ length: days }, (_, i) => midnight(y, m, i + 1));
  }
  const daysToMonday = (wall.getDay() + 6) % 7;
  return Array.from({ length: 7 }, (_, i) => midnight(y, m, d - daysToMonday + i));
}

/**
 * The instant a calendar day (`YYYY-MM-DD`) began in `zone`, ISO: the family's
 * midnight (01:00 where a DST change skips it), or this device's without a zone.
 */
export function dayStartIso(day: string, zone?: string): string {
  if (zone) return zonedWallTimeToUtc(Date.parse(`${day}T00:00:00Z`) / 86_400_000, 0, zone).toISOString();
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).toISOString();
}

/** What one /statistics request takes (the route's MAX_STATISTIC_IDS; a spec keeps the two equal). */
export const SERIES_MAX_IDS = 20;

/**
 * The page's one statistics request per period: the figures' counters and the
 * chart's lines together. The same list for both, so they share one query
 * (and one socket call) per period. At most SERIES_MAX_IDS ids, counters
 * first (the figures need them), then the lines in the order they were set
 * up; a line that does not fit is not drawn and is counted in `leftOut`, so
 * the chart can say so, instead of the whole request being refused.
 */
export function planSeries<L extends { entityId: string }>(
  counters: readonly string[],
  lines: readonly L[],
): { ids: string[]; drawn: L[]; leftOut: number } {
  const ids = new Set(counters.slice(0, SERIES_MAX_IDS));
  const drawn: L[] = [];
  let leftOut = 0;
  for (const line of lines) {
    if (ids.has(line.entityId) || ids.size < SERIES_MAX_IDS) {
      ids.add(line.entityId);
      drawn.push(line);
    } else leftOut++;
  }
  return { ids: [...ids].sort(), drawn, leftOut };
}

/** The window start for the range: the first bucket. */
export function rangeStart(range: SeriesRange, now: Date, zone?: string): Date {
  return new Date(bucketStarts(range, now, zone)[0]);
}

/**
 * One bucket per day (week, month) or month (year), each holding the `change`
 * of every id. No value stays `null`; a negative change — a counter that was
 * reset — is 0 for that bucket only.
 */
export function shapeSeries(
  range: SeriesRange,
  now: Date,
  ids: readonly string[],
  statistics: Record<string, readonly RawPeriod[] | undefined>,
  zone?: string,
): SeriesBucket[] {
  const starts = bucketStarts(range, now, zone);
  const buckets: SeriesBucket[] = starts.map((start) => ({
    start,
    byId: Object.fromEntries(ids.map((id) => [id, null as number | null])),
  }));

  for (const id of ids) {
    for (const p of statistics[id] ?? []) {
      const t = typeof p.start === "number" ? p.start : Date.parse(p.start);
      if (!Number.isFinite(t) || typeof p.change !== "number" || !Number.isFinite(p.change)) continue;
      let idx = -1;
      for (let i = 0; i < starts.length; i++) {
        if (t >= starts[i] && (i === starts.length - 1 || t < starts[i + 1])) idx = i;
      }
      if (idx < 0) continue;
      const value = Math.max(0, p.change);
      const prev = buckets[idx].byId[id];
      buckets[idx].byId[id] = (prev ?? 0) + value;
    }
  }
  return buckets;
}

/** The lighter shade of a node's colour, for the second line of a pair. */
export const SECOND_SHADE = {
  grid: "hsl(var(--energy-grid) / 0.5)",
  battery: "hsl(var(--energy-battery) / 0.5)",
} as const;

export interface ChartLineSpec {
  entityId: string;
  label: string;
  color: string;
  dashed?: boolean;
}

/**
 * The energy chart's lines. `energy_chart_entities` wins when non-empty;
 * otherwise the sensor fields, as before. `labels` are the translated names.
 */
export function energyChartLines(
  config: EnergyConfig | null | undefined,
  labels: { solar: string; gridImport: string; gridExport: string; batteryIn: string; batteryOut: string },
): ChartLineSpec[] {
  if (!config) return [];
  const custom = config.energy_chart_entities?.filter((e) => e?.entity_id) ?? [];
  if (custom.length > 0) {
    return custom.map((e) => ({ entityId: e.entity_id, label: e.label || e.entity_id, color: e.color || "hsl(var(--energy-solar))" }));
  }
  // Each pair (import/export, charged/discharged) in its node's colour, the
  // second half as a lighter shade: the bars told them apart only by order.
  const lines: ChartLineSpec[] = [];
  if (config.solar_energy_today) lines.push({ entityId: config.solar_energy_today, label: labels.solar, color: "hsl(var(--energy-solar))" });
  if (config.grid_import) lines.push({ entityId: config.grid_import, label: labels.gridImport, color: "hsl(var(--energy-grid))" });
  if (config.grid_export) lines.push({ entityId: config.grid_export, label: labels.gridExport, color: SECOND_SHADE.grid });
  if (config.battery_energy_in) lines.push({ entityId: config.battery_energy_in, label: labels.batteryIn, color: "hsl(var(--energy-battery))" });
  if (config.battery_energy_out) lines.push({ entityId: config.battery_energy_out, label: labels.batteryOut, color: SECOND_SHADE.battery });
  return lines;
}

/** The sensors `invert` flips, as entity ids: the power chart reads them the way the flow does. */
export function invertedIds(config: EnergyConfig | null | undefined): string[] {
  const invert = config?.invert ?? {};
  return (Object.keys(invert) as (keyof typeof invert)[])
    .filter((slot) => invert[slot] === true && typeof config?.[slot] === "string" && config[slot])
    .map((slot) => config![slot] as string);
}

/** Power chart overrides: the configured entities, or null for "today's lines". */
export function customPowerLines(config: EnergyConfig | null | undefined): ChartLineSpec[] | null {
  const custom = config?.power_chart_entities?.filter((e) => e?.entity_id) ?? [];
  if (custom.length === 0) return null;
  return custom.map((e) => ({ entityId: e.entity_id, label: e.label || e.entity_id, color: e.color || "hsl(var(--energy-solar))" }));
}
