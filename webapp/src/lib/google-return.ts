/**
 * Where a Google connection started, carried through Google in the OAuth
 * `state` so that the callback can lead back there. A word from a fixed list,
 * never an address: `state` comes back in a URL anyone could have written.
 */
const RETURN_PATHS = { setup: "/setup/calendar" } as const;
export type GoogleReturn = keyof typeof RETURN_PATHS;

/** The start named in a request or a state; null (Settings) for anything else. */
export function parseGoogleReturn(value: unknown): GoogleReturn | null {
  return typeof value === "string" && Object.hasOwn(RETURN_PATHS, value) ? (value as GoogleReturn) : null;
}

export function googleReturnPath(from: GoogleReturn | null): string {
  return from ? RETURN_PATHS[from] : "/settings/google";
}

export function encodeGoogleState(familyId: string, from: GoogleReturn | null): string {
  return Buffer.from(JSON.stringify({ family_id: familyId, ...(from ? { from } : {}) })).toString("base64");
}

/** The family and the start in a returned state; null when it is not one of ours. */
export function decodeGoogleState(state: string | null): { familyId: string; from: GoogleReturn | null } | null {
  if (!state) return null;
  try {
    const data = JSON.parse(Buffer.from(state, "base64").toString()) as { family_id?: unknown; from?: unknown } | null;
    if (typeof data?.family_id !== "string") return null;
    return { familyId: data.family_id, from: parseGoogleReturn(data.from) };
  } catch {
    return null;
  }
}
