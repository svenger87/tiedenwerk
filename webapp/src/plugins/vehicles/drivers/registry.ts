import type { VehicleDriver } from "./types";
import { teslaDriver } from "./tesla";
import { genericEvDriver } from "./generic-ev";

export const VEHICLE_DRIVERS: VehicleDriver[] = [teslaDriver, genericEvDriver];

export function getDriver(vendor: string): VehicleDriver | undefined {
  return VEHICLE_DRIVERS.find((d) => d.id === vendor);
}
