/**
 * The energy page's bar series and chart lines: what the long-term
 * statistics become on screen. Pure, so the shaping is tested without a chart.
 */

import type { EnergyConfig } from "@/types/home-assistant";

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

/** Bucket start times for the range containing `now`: yesterday and today, 7 days, the month's days, or 12 months. */
export function bucketStarts(range: SeriesRange, now: Date): number[] {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  if (range === "yesterday") return [new Date(y, m, d - 1).getTime(), new Date(y, m, d).getTime()];
  if (range === "year") return Array.from({ length: 12 }, (_, i) => new Date(y, i, 1).getTime());
  if (range === "month") {
    const days = new Date(y, m + 1, 0).getDate();
    return Array.from({ length: days }, (_, i) => new Date(y, m, i + 1).getTime());
  }
  const daysToMonday = (now.getDay() + 6) % 7;
  return Array.from({ length: 7 }, (_, i) => new Date(y, m, d - daysToMonday + i).getTime());
}

/** The window start for the range: the first bucket. */
export function rangeStart(range: SeriesRange, now: Date): Date {
  return new Date(bucketStarts(range, now)[0]);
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
): SeriesBucket[] {
  const starts = bucketStarts(range, now);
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
