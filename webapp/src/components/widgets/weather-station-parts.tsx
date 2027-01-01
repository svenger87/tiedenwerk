"use client";

import { ArrowDownRight, ArrowRight, ArrowUpRight, Gauge, RadioTower, Umbrella, Wind, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { useTimeFormat } from "@/hooks/use-time-format";
import type { WeatherData } from "@/hooks/use-weather";
import { formatNumber } from "@/i18n/format-number";
import { formatDay } from "@/lib/format-day";
import { toLocalDateKey } from "@/lib/local-date";
import { pressureUnit, UNIT_LABELS, type UnitSystem } from "@/lib/weather-units";
import type { PressureTrend, StationWeather } from "@/lib/weather-station/types";

/** What the family's own weather station adds to the Weather card, the designed Home's box and the detail view. */

export const TREND_ICON: Record<PressureTrend, LucideIcon> = { rising: ArrowUpRight, falling: ArrowDownRight, steady: ArrowRight };

/** The temperature without its degree sign: a station's with its one decimal, the weather service's whole. Null when nobody has one. */
export function useTemperatureText(weather: WeatherData | null | undefined): string | null {
  const locale = useIntlLocale();
  const measured = weather?.station?.temperature;
  if (measured !== undefined) return formatNumber(measured, locale, 1);
  return weather?.temp === undefined ? null : String(weather.temp);
}

/** What the badge names: the station the temperature comes from, else the place. */
export function useWeatherSource(weather: WeatherData | null | undefined): { name: string; station: boolean } {
  const t = useTranslations("weather");
  const station = weather?.station;
  const measured = !!station && !station.quiet && (station.temperature !== undefined || !weather?.location);
  return measured ? { name: station.name ?? t("stationFallback"), station: true } : { name: weather?.location ?? "", station: false };
}

/** "„Garten“ meldet seit 13:10 nichts. Werte vom Wetterdienst.", or null while the station reports. */
export function useStationQuietText(weather: WeatherData | null | undefined): string | null {
  const t = useTranslations("weather");
  const locale = useIntlLocale();
  const { formatTime } = useTimeFormat();
  const station = weather?.station;
  if (!station?.quiet) return null;
  const name = station.name ? t("stationQuoted", { name: station.name }) : t("stationFallback");
  let quiet = t("stationQuiet", { name });
  if (station.quietSince) {
    const since = new Date(station.quietSince);
    const day = toLocalDateKey(since) === toLocalDateKey(new Date()) ? "" : `${formatDay(since, locale, "dayMonth")}, `;
    quiet = t("stationQuietSince", { name, time: day + formatTime(since) });
  }
  return weather?.missing ? quiet : `${quiet} ${t("stationService")}`;
}

export function StationNote({ text, className = "mt-3" }: { text: string; className?: string }) {
  return (
    <p className={`flex items-start gap-1.5 text-xs text-muted-foreground ${className}`} data-testid="weather-station-quiet">
      <RadioTower className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      {text}
    </p>
  );
}

/** Rain today, gusts and pressure under the weather now: only what the station has, and nothing for one that has none. */
export function StationStrip({ station, units }: { station: StationWeather | undefined; units: UnitSystem }) {
  const t = useTranslations("weather");
  const locale = useIntlLocale();
  if (!station) return null;
  const { rainToday, gustSpeed, pressure, pressureTrend } = station;
  const labels = UNIT_LABELS[units];
  const Trend = pressureTrend && TREND_ICON[pressureTrend];
  const shown = [
    rainToday !== undefined && { icon: Umbrella, label: t("rainToday"), value: `${formatNumber(rainToday, locale, 0, 2)} ${labels.precipitation}` },
    gustSpeed !== undefined && { icon: Wind, label: t("gusts"), value: `${formatNumber(gustSpeed, locale)} ${labels.speed}` },
    pressure !== undefined && { icon: Gauge, label: t("pressure"), value: pressureText(pressure, units, locale), trend: pressureTrend },
  ].filter((x) => x !== false);
  if (shown.length === 0) return null;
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
