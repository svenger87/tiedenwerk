import type { ComponentType } from "react";
import type { Vehicle } from "@/types/database";
import type { VehicleConfig } from "../config";

/**
 * What a vendor still decides: its name and icon in the vendor picker, the
 * config a new car starts with, the picture shown when the household has
 * not uploaded one, and a hint for the entity picker. Every car is drawn by
 * the same card (components/vehicle-card.tsx), so drawing is not a driver's
 * business any more; `vendor` survives because it is a stored column.
 */
export interface VehicleDriver {
  /** Matches `vehicle.vendor` in the DB row. */
  id: Vehicle["vendor"];

  /** i18n key under `vehicles.drivers.<id>.displayName`. Used by the
   *  vendor picker in /settings/vehicles/new. */
  displayNameKey: string;

  /** Lucide icon shown in the vendor picker. */
  icon: ComponentType<{ className?: string; size?: number }>;

  /** Default config blob the new-vehicle flow inserts into the row. */
  defaultConfig: VehicleConfig;

  /** The picture shown when the car has no `image_url`; none = a car icon. */
  defaultImage?: string;

  /** A word entity ids of this vendor's integration tend to contain, for the picker's suggestions. */
  entityPrefixGuess?: string;
}
