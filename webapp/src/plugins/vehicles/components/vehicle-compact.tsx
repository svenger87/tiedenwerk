"use client";

import { useTranslations } from "next-intl";
import { Zap } from "lucide-react";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import type { Vehicle } from "@/types/database";
import { formatReading, READING_DIGITS } from "../entity-read";
import { BATTERY_TEXT, batteryTone } from "../readings";
import { useVehicleReadings } from "../use-vehicle-readings";
import { VehiclePicture } from "./vehicle-picture";

/**
 * A car in a few words: its picture, its name, the charge, and the charging
 * power while it charges or the range otherwise. The strip of cars on
 * /vehicles (a button choosing which card shows, `onSelect`) and the
 * dashboard's vehicles widget (inside the widget's link, no `onSelect`) are
 * both this.
 */
export function VehicleCompact({
  vehicle,
  selected = false,
  onSelect,
}: {
  vehicle: Vehicle;
  selected?: boolean;
  onSelect?: () => void;
}) {
  const t = useTranslations("vehicles.card");
  const intlLocale = useIntlLocale();
  const { readings: r, haConnected, configured } = useVehicleReadings(vehicle);
  const battery = r.battery ? Math.round(r.battery.value) : null;

  const body = (
    <>
      <VehiclePicture vehicle={vehicle} className="h-16 w-24 shrink-0" decorative />
      <span className="flex min-w-0 flex-1 flex-col text-left">
        <span className="[overflow-wrap:anywhere] font-medium">{vehicle.nickname}</span>
        {!haConnected || !configured ? (
          <span className="[overflow-wrap:anywhere] text-sm text-muted-foreground">{t(haConnected ? "notConfiguredShort" : "haNotConnectedShort")}</span>
        ) : (
          <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1 tabular-nums">
            <span className={`text-2xl font-bold tabular-nums ${BATTERY_TEXT[batteryTone(r.battery)]}`} data-testid="vehicle-compact-battery">
              {battery === null ? "—" : battery}
              {battery !== null && <span className="text-sm text-muted-foreground">%</span>}
            </span>
            {r.charging ? (
              <span className="flex items-center gap-1 [overflow-wrap:anywhere] text-sm font-semibold text-energy-grid">
                <Zap className="size-4 shrink-0" aria-label={t("charging")} />
                {formatReading(r.power, { digits: READING_DIGITS.power, locale: intlLocale })}
              </span>
            ) : (
              <span className="[overflow-wrap:anywhere] text-sm text-muted-foreground">
                {formatReading(r.range, { digits: READING_DIGITS.distance, locale: intlLocale })}
              </span>
            )}
          </span>
        )}
      </span>
    </>
  );

  const frame = "flex min-h-11 w-full min-w-0 items-center gap-3 rounded-2xl border bg-card p-3 text-card-foreground elev-sm";
  if (!onSelect) {
    return (
      <div className={`${frame} border-border`} data-testid="vehicle-compact">
        {body}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      data-testid="vehicle-compact"
      className={`${frame} transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        selected ? "border-primary ring-1 ring-primary" : "border-border"
      }`}
    >
      {body}
    </button>
  );
}
