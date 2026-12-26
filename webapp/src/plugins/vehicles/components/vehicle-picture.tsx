"use client";

import { Car } from "lucide-react";
import type { Vehicle } from "@/types/database";
import { getDriver } from "../drivers/registry";

/** The car's picture: the household's own, the vendor's stock one, or a car icon. */
export function VehiclePicture({
  vehicle,
  className,
  decorative = false,
}: {
  vehicle: Vehicle;
  className: string;
  /** Beside the car's name already: no alternative text of its own. */
  decorative?: boolean;
}) {
  const src = vehicle.image_url ?? getDriver(vehicle.vendor)?.defaultImage ?? null;
  if (!src) {
    return (
      <span className={`flex items-center justify-center text-muted-foreground ${className}`} data-vehicle-picture="icon">
        <Car className="size-1/2 max-h-24 max-w-24" strokeWidth={1.25} aria-hidden="true" />
      </span>
    );
  }
  return (
    <img
      src={src}
      loading={decorative ? "lazy" : "eager"}
      decoding="async"
      alt={decorative ? "" : vehicle.nickname}
      className={`object-contain drop-shadow-lg ${className}`}
      data-vehicle-picture="image"
    />
  );
}
