"use client";

import { useMemo } from "react";
import { useEntities } from "@/hooks/use-ha-states";
import { toBaseUnit } from "@/lib/ha/reading";
import { useConfiguredCars } from "@/plugins/vehicles/components/cars-line";
import { normaliseVehicleConfig } from "@/plugins/vehicles/config";
import { readVehicle, vehicleEntityIds, type VehicleReadings } from "@/plugins/vehicles/readings";

/** A car's charging power in watts; a unit-less reading is kW, the unit every car integration charges in. */
function chargingW(power: VehicleReadings["power"]): number | null {
  if (!power) return null;
  if (!power.unit) return power.value * 1000;
  const base = toBaseUnit({ kind: "number", value: power.value, unit: power.unit, deviceClass: null, changedAt: null });
  return base && base.unit === "W" ? base.value : null;
}

/**
 * What the family's cars draw right now, for the energy flow's car node: the
 * sum of `power` over every car whose `charging` is true. `undefined` while
 * no car charges (no node); `null` when one charges at a rate nothing
 * reports (a node with "—").
 *
 * The cars' own hook (`useVehicleReadings`) reads one car; a page cannot call
 * it once per car, so this reads every car's entities from the same shared
 * snapshot in one go and resolves each with the same `readVehicle`.
 */
export function useEvChargingW(): number | null | undefined {
  const cars = useConfiguredCars();
  const configs = useMemo(() => cars.map((c) => normaliseVehicleConfig(c.config)), [cars]);
  const ids = useMemo(() => Array.from(new Set(configs.flatMap((c) => vehicleEntityIds(c)))), [configs]);
  const { entities } = useEntities(ids);
  return useMemo(() => {
    const byId = new Map(entities.map((e) => [e.entity_id, e]));
    let total: number | null | undefined;
    for (const config of configs) {
      const r = readVehicle(config, byId);
      if (!r.charging) continue;
      const w = chargingW(r.power);
      total = total === null || w === null ? null : (total ?? 0) + w;
    }
    return total;
  }, [configs, entities]);
}
