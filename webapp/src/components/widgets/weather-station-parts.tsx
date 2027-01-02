"use client";

import { RadioTower } from "lucide-react";
import { useTranslations } from "next-intl";
import { onDemand } from "@/components/on-demand-part";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { useTimeFormat } from "@/hooks/use-time-format";
import type { WeatherData } from "@/hooks/use-weather";
import { formatNumber } from "@/i18n/format-number";
import { formatDay } from "@/lib/format-day";
import { toLocalDateKey } from "@/lib/local-date";
import { OnDemandModule } from "@/lib/on-demand";
import type { UnitSystem } from "@/lib/weather-units";
import type { StationWeather } from "@/lib/weather-station/types";

/** What the family's own weather station adds to the Weather card, the designed Home's box and the detail view. */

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

const stationStrip = new OnDemandModule(() => import("./weather-station-strip").then((m) => m.StationStrip), { reloadWhenGone: false });
// As high as the row, so that nothing moves when it arrives.
const Strip = onDemand(stationStrip, () => <div className="mt-4 h-[3.5625rem]" aria-hidden="true" />);

/** Rain today, gusts and pressure under the weather now. Its code is fetched only by a family whose station measures one of them. */
export function StationStrip({ station, units }: { station: StationWeather | undefined; units: UnitSystem }) {
  if (!station) return null;
  const { rainToday, gustSpeed, pressure } = station;
  if (rainToday === undefined && gustSpeed === undefined && pressure === undefined) return null;
  return <Strip station={station} units={units} />;
}
