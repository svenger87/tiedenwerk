/**
 * The calendar's search over every event the family has: what is still to
 * come first, soonest first, then what is over, newest first. The events
 * query returns the whole history oldest first, and taking its first twenty
 * hits listed 2024's dentist visits and left out the one today.
 */
export interface SearchableRow {
  title: string | null;
  location?: string | null;
  description?: string | null;
  start_at: string;
  end_at: string;
}

export interface SearchHit<T> {
  row: T;
  /** Over by `now`. */
  past: boolean;
}

/** At least this many letters before the page searches at all. */
export const SEARCH_MIN_LENGTH = 2;

export function searchEventRows<T extends SearchableRow>(
  rows: readonly T[],
  query: string,
  now: Date,
  limit: number,
): { hits: SearchHit<T>[]; total: number } {
  const q = query.trim().toLowerCase();
  if (q.length < SEARCH_MIN_LENGTH) return { hits: [], total: 0 };
  const nowMs = now.getTime();
  const upcoming: T[] = [];
  const past: T[] = [];
  for (const row of rows) {
    const matches =
      row.title?.toLowerCase().includes(q) ||
      row.location?.toLowerCase().includes(q) ||
      row.description?.toLowerCase().includes(q);
    if (!matches) continue;
    (Date.parse(row.end_at) > nowMs ? upcoming : past).push(row);
  }
  upcoming.sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  past.sort((a, b) => Date.parse(b.start_at) - Date.parse(a.start_at));
  const hits = [
    ...upcoming.map((row) => ({ row, past: false })),
    ...past.map((row) => ({ row, past: true })),
  ];
  return { hits: hits.slice(0, limit), total: hits.length };
}
