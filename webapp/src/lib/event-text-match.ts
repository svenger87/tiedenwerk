/**
 * What looking for an event by its words means, for the integration API
 * (integration-event-search.ts) and the calendar page (calendar-search.ts).
 * On its own because the page is browser code, and the API's module reaches
 * the server's database client.
 */

/** Columns the text is looked for in. */
export const SEARCH_COLUMNS = ["title", "location", "description"] as const;
export const MAX_QUERY_LENGTH = 200;

/**
 * `text` as a regular expression that matches exactly that text: every
 * ASCII character that is not a letter, digit or space gets a backslash.
 */
export function literalPattern(text: string): string {
  return text.replace(/[!-/:-@[-`{-~]/g, (c) => `\\${c}`);
}
