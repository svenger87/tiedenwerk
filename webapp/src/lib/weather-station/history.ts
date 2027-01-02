/**
 * The last two days of a station's pressure and temperature
 * (migrations/166_weather_station_history.sql): enough for the trend over
 * three hours and today's range, and no more is kept. Server only; each
 * function throws when the database does not answer.
 */

import { createAdminClient } from "@/lib/db/server";
import type { StationReading } from "./types";
import type { HistoryRow } from "./trend";

export const HISTORY_KEEP_MS = 48 * 60 * 60_000;
/** At most one row in this time. */
export const HISTORY_EVERY_MS = 5 * 60_000;

const table = () => createAdminClient().from("weather_station_history");
const failed = (what: string, error: { message: string } | null) => {
  if (error) throw new Error(`weather station history, ${what}: ${error.message}`);
};

export async function addToHistory(familyId: string, reading: StationReading): Promise<void> {
  if (reading.pressureHpa === undefined && reading.temperatureC === undefined) return;
  const { error } = await table().upsert(
    {
      family_id: familyId, measured_at: reading.measuredAt,
      pressure_hpa: reading.pressureHpa ?? null, temperature_c: reading.temperatureC ?? null,
    },
    { onConflict: "family_id,measured_at", ignoreDuplicates: true },
  );
  failed("save", error);
}

export async function pruneHistory(familyId: string, now: number): Promise<void> {
  const { error } = await table().delete().eq("family_id", familyId).lt("measured_at", new Date(now - HISTORY_KEEP_MS).toISOString());
  failed("prune", error);
}

/** Another station's values say nothing about this one. */
export async function clearHistory(familyId: string): Promise<void> {
  const { error } = await table().delete().eq("family_id", familyId);
  failed("clear", error);
}

export async function readHistory(familyId: string, since: number): Promise<HistoryRow[]> {
  const { data, error } = await table()
    .select("measured_at, pressure_hpa, temperature_c")
    .eq("family_id", familyId)
    .gte("measured_at", new Date(since).toISOString())
    .order("measured_at", { ascending: true });
  failed("read", error);
  return (data ?? []).map((r) => ({ at: Date.parse(r.measured_at), pressureHpa: r.pressure_hpa, temperatureC: r.temperature_c }));
}

/** When the station last measured, as far as the history knows. */
export async function lastInHistory(familyId: string): Promise<string | null> {
  const { data, error } = await table()
    .select("measured_at").eq("family_id", familyId).order("measured_at", { ascending: false }).limit(1).maybeSingle();
  failed("last", error);
  return data ? new Date(data.measured_at).toISOString() : null;
}
