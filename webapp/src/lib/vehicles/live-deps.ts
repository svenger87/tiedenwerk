import { createAdminClient } from "@/lib/db/server";
import { getHaStates } from "@/lib/home/ha-client";
import type { VehicleDeps, VehicleRow } from "@/lib/vehicles/status";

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
