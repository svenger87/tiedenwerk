import type { createAdminClient } from "@/lib/db/server";
import { mailServers } from "./config";
import { emailRecipientFor } from "./preferences";

type Db = ReturnType<typeof createAdminClient>;

/**
 * The families in which somebody gets mails of this type: with a mail server,
 * and a person who wants them. The reminder jobs queue for these whether or
 * not a device of the family takes pushes. Throws when it cannot be read.
 */
export async function familiesWantingMail(db: Db, notificationType: string): Promise<Set<string>> {
  const servers = await mailServers(db);
  if (servers.size === 0) return new Set();
  const { data: settings, error } = await db
    .from("person_email_settings").select("*").eq("email_notifications_enabled", true);
  if (error) throw error;
  const wanting = (settings ?? []).filter((row) => servers.has(row.family_id) && emailRecipientFor(row, notificationType));
  if (wanting.length === 0) return new Set();
  const { data: people, error: peopleError } = await db
    .from("people").select("id").in("id", wanting.map((row) => row.person_id)).is("deleted_at", null);
  if (peopleError) throw peopleError;
  const there = new Set((people ?? []).map((person) => person.id));
  return new Set(wanting.filter((row) => there.has(row.person_id)).map((row) => row.family_id));
}
