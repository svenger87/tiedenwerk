import { createHash, randomBytes } from "node:crypto";
import { createAdminClient } from "@/lib/db/server";

export function hashLocationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createLocationToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Machine authentication for the native location companion.
 * The bearer key is random, device-scoped and stored only as a SHA-256 hash.
 * This is a separate authentication boundary from a browser family session.
 */
export async function requireLocationAgent(token: string) {
  if (token.length < 32 || token.length > 256) return null;
  const db = createAdminClient() as any;
  const { data, error } = await db.from("device_location_agents")
    .select("device_id, family_id, person_id, enabled, last_reported_at")
    .eq("token_hash", hashLocationToken(token)).eq("enabled", true).maybeSingle();
  if (error || !data) return null;
  return data as {
    device_id: string; family_id: string; person_id: string;
    enabled: boolean; last_reported_at: string | null;
  };
}
