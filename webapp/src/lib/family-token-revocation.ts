import { FAMILY_TOKEN_TTL_SECONDS } from "@/lib/family-token-timing";
import { tokenClaims } from "@/lib/rest-proxy";

/**
 * Which family tokens stopped counting before they ran out.
 *
 * A family token (lib/family-jwt.ts) is good for an hour and PostgREST only
 * checks its signature, so a device removed in Settings, or signed out by a
 * new join code, could go on using the one it already had. The /rest/v1
 * forwarder asks here first.
 *
 * Kept in memory rather than looked up: the webapp is one process, a token
 * older than its lifetime is refused by PostgREST anyway, and this way a
 * request costs no database round trip. While nothing was revoked in the last
 * hour it costs nothing at all; otherwise one JSON.parse of the token's
 * claims and a walk over a handful of entries. The price is that a restart
 * forgets: a token revoked just before one works until it runs out.
 *
 * An entry refuses the tokens issued up to its moment, not a device for
 * good: a device that joins again keeps its row, and its new token counts.
 *
 * On globalThis because route bundles can each hold their own copy of a module.
 */
interface Revocation {
  familyId: string;
  /** One device, or null for the whole family. */
  deviceId: string | null;
  /** With the whole family: the device that stays signed in. */
  exceptDeviceId: string | null;
  /** Milliseconds; tokens issued up to here are refused. */
  at: number;
}

const KEY = Symbol.for("tiedenwerk.familyTokenRevocations");
const store = globalThis as unknown as Record<symbol, Revocation[] | undefined>;

function add(entry: Revocation): void {
  const oldest = entry.at - FAMILY_TOKEN_TTL_SECONDS * 1000;
  store[KEY] = [
    // Without the expired ones, and the one this entry replaces.
    ...(store[KEY] ?? []).filter(
      (r) =>
        r.at > oldest &&
        !(r.familyId === entry.familyId && r.deviceId === entry.deviceId && r.exceptDeviceId === entry.exceptDeviceId),
    ),
    entry,
  ];
}

/** The device was removed: the tokens it holds stop working. */
export function revokeDeviceTokens(familyId: string, deviceId: string, now = Date.now()): void {
  add({ familyId, deviceId: deviceId.toLowerCase(), exceptDeviceId: null, at: now });
}

/** Everyone but `exceptDeviceId` was signed out: the family's tokens stop working. */
export function revokeFamilyTokens(familyId: string, exceptDeviceId: string | null, now = Date.now()): void {
  add({ familyId, deviceId: null, exceptDeviceId: exceptDeviceId?.toLowerCase() ?? null, at: now });
}

/**
 * Whether this request's bearer token was revoked. Unverified claims are
 * enough: PostgREST checks the signature of whatever is let through, so a
 * token edited to slip past here is refused there.
 */
export function carriesRevokedToken(headers: Headers): boolean {
  const revocations = store[KEY];
  if (!revocations?.length) return false;
  const claims = tokenClaims(headers.get("authorization"));
  if (!claims || typeof claims.family_id !== "string") return false;
  const deviceId = typeof claims.device_id === "string" ? claims.device_id.toLowerCase() : null;
  const issuedAt = typeof claims.iat === "number" ? claims.iat * 1000 : 0;
  return revocations.some(
    (r) =>
      r.familyId === claims.family_id &&
      issuedAt <= r.at &&
      (r.deviceId === null ? deviceId === null || deviceId !== r.exceptDeviceId : deviceId === r.deviceId),
  );
}
