/**
 * What a screen reads off an event about a change its Google or CalDAV
 * calendar has not got. Apart from lib/event-unsent.ts, which compares and
 * sends, so that a page showing events does not load that too.
 */

export const UNSENT_FIELDS = ["title", "description", "location", "times", "person_id"] as const;
export type UnsentField = (typeof UNSENT_FIELDS)[number];

/** Why a change can never be sent, as `events.unsent_error` holds it. */
export type UnsentError =
  /** The event is not in the other calendar any more. */
  | "gone"
  /** One date of a repeating CalDAV event, which is one object on the server. */
  | "recurring"
  /** The other calendar does not accept it: no right to write, say. */
  | "refused";

/** What a calendar app shows for the note, from a row the browser read; null when the event is in step. */
export function unsentState(row: { unsent_at?: string | null; unsent_error?: string | null }): "waiting" | UnsentError | null {
  if (!row.unsent_at) return null;
  const error = row.unsent_error;
  return error === "gone" || error === "recurring" || error === "refused" ? error : error ? "refused" : "waiting";
}

/** `events.sync_notice` as stored: read back checked, it is JSON. */
export function readSyncNotice(value: unknown): { fields: UnsentField[]; at: string } | null {
  const notice = value as { fields?: unknown; at?: unknown } | null;
  if (!notice || typeof notice !== "object" || !Array.isArray(notice.fields) || typeof notice.at !== "string") return null;
  const fields = UNSENT_FIELDS.filter((f) => (notice.fields as unknown[]).includes(f));
  return fields.length > 0 && !Number.isNaN(Date.parse(notice.at)) ? { fields, at: notice.at } : null;
}
