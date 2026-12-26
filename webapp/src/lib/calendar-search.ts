import type { createClient } from "@/lib/db/client";
import { VISIBLE_CALENDARS } from "@/lib/google-calendar-reconcile";
import { literalPattern, MAX_QUERY_LENGTH, SEARCH_COLUMNS } from "@/lib/integration-event-search";

/**
 * The calendar's search over every event the family has: what is still to
 * come first, soonest first, then what is over, newest first. The database
 * does the looking: the page used to download the whole history, years of
 * synced calendars with their descriptions, to show twenty lines of it.
 */
export interface SearchHit<T> {
  row: T;
  /** Over by `now`. */
  past: boolean;
}

export interface SearchResult<T> {
  hits: SearchHit<T>[];
  /** How many there are in all, for "show more". */
  total: number;
}

/** At least this many letters before the page searches at all. */
export const SEARCH_MIN_LENGTH = 2;

/**
 * "The title, the place or the description contains `query`, ignoring case",
 * as one PostgREST `or`. The text is a literal pattern (literalPattern) in
 * double quotes, inside which `,` `(` `)` `.` are plain characters and only
 * `"` and `\` need a backslash, so it can neither end its clause nor start
 * another one.
 */
export function eventTextFilter(query: string): string {
  const pattern = literalPattern([...query.trim()].slice(0, MAX_QUERY_LENGTH).join(""));
  const quoted = `"${pattern.replace(/[\\"]/g, "\\$&")}"`;
  return SEARCH_COLUMNS.map((column) => `${column}.imatch.${quoted}`).join(",");
}

/** The first `limit` hits and the number of all of them. Throws on a database error. */
export async function searchCalendarEvents<T>(
  db: ReturnType<typeof createClient>,
  familyId: string,
  query: string,
  now: Date,
  limit: number,
): Promise<SearchResult<T>> {
  if (query.trim().length < SEARCH_MIN_LENGTH) return { hits: [], total: 0 };
  // What useEvents reads (hooks/use-queries.ts): a hit opens like any event.
  const found = () =>
    db
      .from("events")
      .select("*, calendar:calendars!inner(family_id, person_id, color, name, is_holidays, is_waste_collection)", { count: "exact" })
      .eq("calendar.family_id", familyId)
      .or(VISIBLE_CALENDARS, { referencedTable: "calendar" })
      .or(eventTextFilter(query))
      .limit(limit);
  const [upcoming, past] = await Promise.all([
    found().gt("end_at", now.toISOString()).order("start_at", { ascending: true }).order("id"),
    found().lte("end_at", now.toISOString()).order("start_at", { ascending: false }).order("id"),
  ]);
  if (upcoming.error) throw upcoming.error;
  if (past.error) throw past.error;
  const hits = [
    ...upcoming.data.map((row) => ({ row: row as T, past: false })),
    ...past.data.map((row) => ({ row: row as T, past: true })),
  ];
  return { hits: hits.slice(0, limit), total: (upcoming.count ?? 0) + (past.count ?? 0) };
}
