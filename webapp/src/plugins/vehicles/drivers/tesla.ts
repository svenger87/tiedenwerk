import { Car } from "lucide-react";
import type { VehicleDriver } from "./types";

/**
 * A car read through one of Home Assistant's Tesla integrations. Drawn by the
 * same card as every car; the vendor keeps its stock picture and its name in
 * the vendor picker (`vehicles.vendor = 'tesla'` is a stored value).
 */
export const teslaDriver: VehicleDriver = {
  id: "tesla",
  displayNameKey: "tesla",
  icon: Car,
  defaultConfig: {},
  defaultImage: "/images/tesla-model-y.png",
  entityPrefixGuess: "tesla",
};
