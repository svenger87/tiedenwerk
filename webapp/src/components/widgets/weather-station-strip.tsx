"use client";

import { ArrowDownRight, ArrowRight, ArrowUpRight, Gauge, Umbrella, Wind, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { formatNumber } from "@/i18n/format-number";
import { pressureUnit, UNIT_LABELS, type UnitSystem } from "@/lib/weather-units";
import type { PressureTrend, StationWeather } from "@/lib/weather-station/types";

export const TREND_ICON: Record<PressureTrend, LucideIcon> = { rising: ArrowUpRight, falling: ArrowDownRight, steady: ArrowRight };

/** Rain today, gusts and pressure: only what the station has. Drawn through weather-station-parts.tsx, which fetches it. */
export function StationStrip({ station, units }: { station: StationWeather; units: UnitSystem }) {
  const t = useTranslations("weather");
  const locale = useIntlLocale();
  const { rainToday, gustSpeed, pressure, pressureTrend } = station;
  const labels = UNIT_LABELS[units];
  const Trend = pressureTrend && TREND_ICON[pressureTrend];
  const shown = [
    rainToday !== undefined && { icon: Umbrella, label: t("rainToday"), value: `${formatNumber(rainToday, locale, 0, 2)} ${labels.precipitation}` },
    gustSpeed !== undefined && { icon: Wind, label: t("gusts"), value: `${formatNumber(gustSpeed, locale)} ${labels.speed}` },
    pressure !== undefined && { icon: Gauge, label: t("pressure"), value: pressureText(pressure, units, locale), trend: pressureTrend },
  ].filter((x) => x !== false);
  return (
    // Thirds, but a pressure in inHg with its arrow may take a little more on a phone.
    // In a narrow card (four to a row) the labels need the icons' room.
    <div className="mt-4 border-t border-border/30 pt-4 [container-type:inline-size]">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(32%,auto)] gap-2" data-testid="weather-station-strip">
      {shown.map(({ icon: Icon, label, value, ...rest }) => (
        <div key={label} className="min-w-0">
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <Icon className="size-3.5 shrink-0 [@container(max-width:18rem)]:hidden" strokeWidth={1.75} aria-hidden="true" />
            <span className="min-w-0 truncate">{label}</span>
          </p>
          <p className="flex items-center gap-0.5 whitespace-nowrap text-base font-medium tabular-nums">
            {value}
            {"trend" in rest && rest.trend && Trend && (
              <>
                <Trend className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                <span className="sr-only">{t(`pressureTrend.${rest.trend}`)}</span>
              </>
            )}
          </p>
        </div>
      ))}
    </div>
    </div>
  );
}

/** Ungrouped, as a barometer reads: 1008, not 1.008. */
export function pressureText(value: number, units: UnitSystem, locale: string): string {
  const shown = units === "metric" ? String(value) : formatNumber(value, locale, 2);
  return `${shown} ${pressureUnit(units)}`;
}
