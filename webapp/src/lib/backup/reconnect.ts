import { SECRET_FIELDS, splitSecrets } from "@/lib/integration-secrets";
import { SETTINGS_KEYS } from "@/lib/settings-keys";

/**
 * What a family has to connect again after a restore. No credential is ever
 * in a backup, so the backup names the connections it had to leave out (by
 * key or id, never a value) and the restore can say how many there are.
 */

/** Kept beside the credentials, but not a connection to anything. */
const NO_CONNECTION: ReadonlySet<string> = new Set([SETTINGS_KEYS.settingsPin, "calendar_feed"]);

/** Whether any credential is left in a stored value: a cleared one stays behind as "" or {}. */
function holdsSomething(value: unknown): boolean {
  if (typeof value === "string") return value !== "";
  return typeof value === "object" && value !== null && Object.values(value).some(holdsSomething);
}

type Row = Record<string, unknown>;

export function connectionsLeftOut(
  rows: { secrets: Row[]; settings: Row[]; tokens: Row[] },
  now: number = Date.now(),
): string[] {
  const names = new Set<string>();
  for (const { key, value } of rows.secrets) {
    if (typeof key === "string" && !NO_CONNECTION.has(key) && holdsSomething(value)) names.add(key);
  }
  // A credential still inside its settings row, from before they were kept apart.
  for (const { key, value } of rows.settings) {
    if (typeof key !== "string" || NO_CONNECTION.has(key) || !SECRET_FIELDS[key]) continue;
    if (holdsSomething(splitSecrets(key, value).secretValue)) names.add(key);
  }
  // Home Assistant and assistants that sign in here, while they still can.
  const ahead = (t: unknown) => typeof t === "string" && Date.parse(t) > now;
  for (const { id, revoked_at, expires_at, refresh_expires_at } of rows.tokens) {
    if (!revoked_at && (!expires_at || ahead(expires_at) || ahead(refresh_expires_at))) names.add(`token:${id}`);
  }
  return [...names].sort();
}

/** The same list out of a backup, read as untrusted. One from before it was written has none. */
export function connectionsIn(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((n): n is string => typeof n === "string" && n !== "") : [];
}
