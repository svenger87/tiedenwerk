import { createAdminClient } from "@/lib/db/server";
import type { EcowittCurrent } from "@/lib/ecowitt-provider";

export async function storeEcowittSnapshot(familyId: string, snapshot: EcowittCurrent): Promise<void> {
  const observedDefault = snapshot.observedAt ?? new Date().toISOString();
  const rows = snapshot.fields.map((field) => ({
    family_id: familyId,
    sensor_key: field.key,
    value: field.value,
    unit: field.unit ?? null,
    observed_at: field.time && Number.isFinite(Number(field.time))
      ? new Date(Number(field.time) * 1000).toISOString()
      : observedDefault,
  }));
  if (!rows.length) return;
  const { error } = await (createAdminClient() as any)
    .from("ecowitt_observations")
    .upsert(rows, { onConflict: "family_id,sensor_key,observed_at", ignoreDuplicates: true });
  if (error) throw new Error("Could not store Ecowitt observations");
  // Keep the database bounded: 30 days of high-frequency local snapshots.
  const cutoff = new Date(Date.now() - 30 * 86400_000).toISOString();
  await (createAdminClient() as any).from("ecowitt_observations")
    .delete().eq("family_id", familyId).lt("observed_at", cutoff);
}

export async function getEcowittMappings(familyId: string) {
  const { data, error } = await (createAdminClient() as any)
    .from("ecowitt_sensor_mappings")
    .select("sensor_key,display_name,role,updated_at")
    .eq("family_id", familyId);
  if (error) throw new Error("Could not read Ecowitt sensor mappings");
  return data ?? [];
}
