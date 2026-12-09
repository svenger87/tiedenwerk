import { createAdminClient } from "@/lib/db/server";
import { getHaStates } from "@/lib/home/ha-client";
import { SETTINGS_KEYS } from "@/lib/settings-keys";
import { pluginOn } from "@/lib/creatures/rules";
import { chargingCarsW, listVehicleStatuses, type VehicleDeps, type VehicleRow } from "@/lib/vehicles/status";

/** The vehicle reads of a running server: the family's rows, and Home Assistant's states. */
export const liveVehicleDeps: VehicleDeps = {
  loadVehicles: async (familyId) => {
    const { data, error } = await createAdminClient()
      .from("vehicles")
      .select("id, family_id, vendor, nickname, config")
      .eq("family_id", familyId)
      .order("position", { ascending: true })
      .limit(50);
    if (error) throw error;
    return (data ?? []) as VehicleRow[];
  },
  getHaStates: (familyId, entityIds) => getHaStates(familyId, entityIds),
};

/**
 * What the family's cars charge with right now, in watts, for the energy
 * answer. Null (nothing to add) while the vehicles plugin is off, as the
 * energy page sees no cars then, or when the rate is unknown. Called only
 * while the wallbox setting is off, so no car is read otherwise.
 */
export async function liveChargingCarsW(familyId: string): Promise<number | null> {
  const { data } = await createAdminClient()
    .from("settings")
    .select("value")
    .eq("family_id", familyId)
    .eq("key", SETTINGS_KEYS.enabledPlugins)
    .maybeSingle();
  if (!pluginOn(data?.value, "vehicles")) return null;
  return chargingCarsW((await listVehicleStatuses(familyId, liveVehicleDeps)).vehicles);
}
