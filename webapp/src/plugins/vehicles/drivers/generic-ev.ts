import { Car } from "lucide-react";
import type { VehicleDriver } from "./types";

/**
 * Every electric car that is not read through a Tesla integration: BMW, VW,
 * Kia/Hyundai, Renault, Polestar, Volvo, MG… all expose the same handful of
 * things through Home Assistant under different entity names, so naming which
 * entity fills which slot is the only vendor-specific work there is. Drawn by
 * the same card as every car; without an uploaded picture it shows a car icon.
 */
export const genericEvDriver: VehicleDriver = {
  id: "generic-ev",
  displayNameKey: "generic-ev",
  icon: Car,
  defaultConfig: {},
};
