/**
 * Whether Home Assistant is set up, and whether it took the token we hold.
 *
 * Shared by the room screen and the Home screen's device menu, which used to
 * answer "is it connected?" differently: the menu counted an address without
 * a token as connected, opened, and then could do nothing.
 */

/**
 * How often the screens re-read the family's entity states by default: the
 * shared poll (hooks/use-ha-states.ts), the room screen's footer and the
 * optimistic settle (lib/home-assistant-optimism.ts) all take it from here.
 */
export const HA_STATES_POLL_MS = 10_000;

/** Set up enough to be asked anything: an address and a token. */
export function isHaConnected(
  settings: { url?: string | null; access_token?: string | null } | null | undefined,
): boolean {
  return !!settings?.url && !!settings?.access_token;
}

/**
 * The `code` the states route answers with when Home Assistant itself refused
 * the saved token (its 401). Sent as a 502, not passed through as a 401: a 401
 * from our own route already means "nothing is configured", and the screens
 * read it that way. A rejected token is a different thing with a different
 * fix — the household has to reconnect.
 */
export const HA_TOKEN_REJECTED = "ha_token_rejected";

/** Home Assistant answered, and said no to the token. */
export class HaTokenRejectedError extends Error {
  readonly code = HA_TOKEN_REJECTED;
  constructor() {
    super("Home Assistant refused the saved token");
    this.name = "HaTokenRejectedError";
  }
}

export function isHaTokenRejected(error: unknown): boolean {
  return (
    error instanceof HaTokenRejectedError ||
    (typeof error === "object" && error !== null && (error as { code?: unknown }).code === HA_TOKEN_REJECTED)
  );
}

/**
 * What a failed answer from `/api/homeassistant/states` means.
 *
 * - `not_configured`: our own 401 — no address or token saved (or no session).
 * - `token_rejected`: Home Assistant refused the token; reconnect.
 * - `failed`: anything else — Home Assistant down, a timeout, our server.
 */
export function statesFailure(status: number, body: unknown): "not_configured" | "token_rejected" | "failed" {
  if (status === 401) return "not_configured";
  if (typeof body === "object" && body !== null && (body as { code?: unknown }).code === HA_TOKEN_REJECTED) {
    return "token_rejected";
  }
  return "failed";
}
