"use client";

import { useMemo } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Car, ChevronRight } from "lucide-react";
import { useVehicles } from "@/hooks/use-vehicles";
import { useIsPluginEnabled } from "@/hooks/use-enabled-plugins";
import { formatPercent } from "@/lib/format-percent";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import type { Vehicle } from "@/types/database";
import { isVehicleConfigured, normaliseVehicleConfig } from "../config";
import { useVehicleReadings } from "../use-vehicle-readings";

/** More than this and the rest are a "+N": the line stays a line on a phone. */
const MAX_CARS = 3;

const NO_CARS: Vehicle[] = [];

/**
 * The family's cars the Home menu can say something about: the vehicles
 * plugin on, and set up enough to show (`isVehicleConfigured`), in the
 * family's order. Empty while either is unknown or off.
 */
export function useConfiguredCars(wanted = true): Vehicle[] {
  const enabled = useIsPluginEnabled("vehicles");
  const { data: vehicles } = useVehicles(wanted);
  return useMemo(
    () => (wanted && enabled && vehicles ? vehicles.filter((v) => isVehicleConfigured(normaliseVehicleConfig(v.config))) : NO_CARS),
    [wanted, enabled, vehicles],
  );
}

/**
 * How the cars are doing, in one line of the Home screen's device menu: each
 * car's name, its charge and whether it charges ("Model Y · 64 % · charging"),
 * "plugged in" when it is and does not, and nothing when nothing says —
 * unknown is a dash, never a guess. At most three cars, then "+N". The whole
 * line is one link to /vehicles; `onNavigate` closes the menu on the way.
 *
 * Every car reads the family's one Home Assistant poll (`useVehicleReadings`),
 * so the line asks nothing the menu has not asked already.
 */
export function CarsLine({ onNavigate }: { onNavigate(): void }) {
  const t = useTranslations("homeAutomation.fab.cars");
  const cars = useConfiguredCars();
  if (cars.length === 0) return null;
  const shown = cars.slice(0, MAX_CARS);
  const more = cars.length - shown.length;
  return (
    <Link
      href="/vehicles"
      onClick={onNavigate}
      data-cars-line
      className="flex min-h-11 items-center gap-3 rounded-2xl border border-border bg-card px-4 py-2.5 text-card-foreground elev-sm transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Car className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-5 gap-y-1">
        {shown.map((car) => (
          <CarRow key={car.id} vehicle={car} />
        ))}
        {more > 0 && (
          <span data-cars-more className="text-sm text-muted-foreground">
            {t("more", { count: more })}
          </span>
        )}
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </Link>
  );
}

function CarRow({ vehicle }: { vehicle: Vehicle }) {
  const t = useTranslations("homeAutomation.fab.cars");
  const intlLocale = useIntlLocale();
  const { readings: r, pluggedIn } = useVehicleReadings(vehicle);
  const battery = r.battery
    ? formatPercent(r.battery.value, intlLocale)
    : "—";
  // Charging when it does; plugged in when something says so; otherwise nothing.
  const status = r.charging ? t("charging") : pluggedIn === true ? t("pluggedIn") : null;
  return (
    <span data-car-row className="min-w-0 truncate text-sm">
      <span className="font-medium">{vehicle.nickname}</span>
      <span className="text-muted-foreground">
        {" · "}
        <span className="tabular-nums">{battery}</span>
        {status && ` · ${status}`}
      </span>
    </span>
  );
}
