import type { createAdminClient } from "@/lib/db/server";
import type { SmtpConfig } from "./smtp";

type Db = ReturnType<typeof createAdminClient>;

/** The mail server's row in integration_secrets: all of it is kept there, never in `settings`. */
export const SMTP_KEY = "smtp_mail";

/** The stored mail server, or null when there is none or something is missing. */
export function smtpConfigOf(value: unknown): SmtpConfig | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const port = Number(v.port);
  if (typeof v.host !== "string" || typeof v.username !== "string" || typeof v.password !== "string"
    || typeof v.fromAddress !== "string" || !v.host || !v.username || !v.password || !v.fromAddress
    || !Number.isInteger(port)) return null;
  return {
    host: v.host, port, username: v.username, password: v.password,
    fromAddress: v.fromAddress, fromName: typeof v.fromName === "string" ? v.fromName : "Tiedenwerk",
  };
}

/** The mail server of every family that has one, or of these families. Throws when it cannot be read. */
export async function mailServers(db: Db, familyIds?: string[]): Promise<Map<string, SmtpConfig>> {
  let query = db.from("integration_secrets").select("family_id, value").eq("key", SMTP_KEY);
  if (familyIds) query = query.in("family_id", familyIds);
  const { data, error } = await query;
  if (error) throw error;
  const servers = new Map<string, SmtpConfig>();
  for (const row of data ?? []) {
    const config = smtpConfigOf(row.value);
    if (config) servers.set(row.family_id, config);
  }
  return servers;
}
