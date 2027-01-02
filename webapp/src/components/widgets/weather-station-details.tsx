"use client";

import type { ReactNode } from "react";
import { BatteryLow, Droplets, Gauge, RadioTower, Sun, Thermometer, Umbrella, Wind, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { useTimeFormat } from "@/hooks/use-time-format";
import { formatNumber } from "@/i18n/format-number";
import type { StationWeather } from "@/lib/weather-station/types";
import { uvLevel } from "@/lib/weather-station/uv-level";
import { UNIT_LABELS, type UnitSystem } from "@/lib/weather-units";
import { compassPoint } from "@/lib/wind-direction";
import { SensorIcon } from "./weather-station-sensor-icon";
import { pressureText, TREND_ICON } from "./weather-station-strip";

function Tile({ icon: Icon, label, value, children }: { icon: LucideIcon; label: string; value: string; children?: ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border border-border/60 p-3">
      <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <span className="min-w-0 truncate">{label}</span>
      </p>
      {/* On a narrow phone "1.120 W/m²" takes two lines instead of leaving its tile. */}
      <p className="mt-1 text-2xl font-light tabular-nums">{value}</p>
      {children && <div className="mt-0.5 text-xs tabular-nums text-muted-foreground first-letter:uppercase">{children}</div>}
    </div>
  );
}

/**
 * The family's own station in the weather dialog: a tile for each thing it
 * measures, and its other sensors. Its words (`weatherStation`) come with the
 * dialog (i18n/idle-texts.ts).
 */
export function StationDetails({ station, units }: { station: StationWeather; units: UnitSystem }) {
  const t = useTranslations("weatherStation");
  const { formatTime } = useTimeFormat();
  return (
    <section data-testid="weather-station-details" aria-labelledby="weather-station-heading">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h3 id="weather-station-heading" className="flex min-w-0 items-center gap-3 font-display text-xl font-semibold">
          <span className="icon-badge shrink-0">
            <RadioTower className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <span className="min-w-0 [overflow-wrap:anywhere]">{station.name ? t("titleNamed", { name: station.name }) : t("title")}</span>
        </h3>
        {station.measuredAt && (
          <span className="text-sm tabular-nums text-muted-foreground">{t("measuredAt", { time: formatTime(new Date(station.measuredAt)) })}</span>
        )}
      </div>
      <StationTiles station={station} units={units} />
      <StationSensors station={station} />
    </section>
  );
}

function StationTiles({ station, units }: { station: StationWeather; units: UnitSystem }) {
  const t = useTranslations("weatherStation");
  const common = useTranslations("weather");
  const locale = useIntlLocale();
  const { speed, precipitation } = UNIT_LABELS[units];
  const number = (value: number, digits = 1) => formatNumber(value, locale, 0, digits);
  const degrees = (value: number) => `${formatNumber(value, locale, 1)}°`;
  const { temperature, today, humidity, dewPoint, pressure, pressureTrend, pressureChange, windSpeed, gustSpeed, rainToday, rainRate, uvIndex, solarWm2 } = station;
  const from = compassPoint(station.windDeg);
  const Trend = pressureTrend && TREND_ICON[pressureTrend];
  const change = pressureChange === undefined ? "" : pressureText(Math.abs(pressureChange), units, locale);
  const gusts = gustSpeed === undefined ? null : t("gusts", { value: number(gustSpeed), unit: speed });
  const rate = rainRate === undefined ? null : rainRate === 0 ? t("dryNow") : t("rainNow", { value: number(rainRate, 2), unit: precipitation });

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {temperature !== undefined && (
        <Tile icon={Thermometer} label={t("temperature")} value={degrees(temperature)}>
          {today && t("todayRange", { low: degrees(today.low), high: degrees(today.high) })}
        </Tile>
      )}
      {humidity !== undefined && (
        <Tile icon={Droplets} label={t("humidity")} value={t("percent", { value: humidity })}>
          {dewPoint !== undefined && t("dewPoint", { value: degrees(dewPoint) })}
        </Tile>
      )}
      {pressure !== undefined && (
        <Tile icon={Gauge} label={common("pressure")} value={pressureText(pressure, units, locale)}>
          {Trend && (
            <span className="flex items-start gap-1">
              <Trend className="size-3.5 shrink-0" aria-hidden="true" />
              {pressureTrend === "steady" ? t("pressureSteady") : t(pressureTrend === "rising" ? "pressureMore" : "pressureLess", { change })}
            </span>
          )}
        </Tile>
      )}
      {windSpeed !== undefined ? (
        <Tile icon={Wind} label={t("wind")} value={`${number(windSpeed)} ${speed}`}>
          {[from && common(`windFrom.${from}`), gusts].filter(Boolean).join(", ") || null}
        </Tile>
      ) : (
        gustSpeed !== undefined && <Tile icon={Wind} label={common("gusts")} value={`${number(gustSpeed)} ${speed}`} />
      )}
      {rainToday !== undefined ? (
        <Tile icon={Umbrella} label={common("rainToday")} value={`${number(rainToday, 2)} ${precipitation}`}>{rate}</Tile>
      ) : (
        rainRate !== undefined && <Tile icon={Umbrella} label={t("rain")} value={`${number(rainRate, 2)} ${precipitation}/h`} />
      )}
      {uvIndex !== undefined && <Tile icon={Sun} label={t("uv")} value={number(uvIndex)}>{t(`uvLevel.${uvLevel(uvIndex)}`)}</Tile>}
      {solarWm2 !== undefined && <Tile icon={Sun} label={t("solar")} value={`${number(solarWm2, 0)} W/m²`} />}
    </div>
  );
}

function StationSensors({ station }: { station: StationWeather }) {
  const t = useTranslations("weatherStation");
  const locale = useIntlLocale();
  if (station.sensors.length === 0) return null;
  return (
    <>
      <h4 className="mb-2 mt-6 font-medium">{t("moreSensors")}</h4>
      <ul className="divide-y divide-border/60 rounded-xl border border-border/60">
        {station.sensors.map((sensor, i) => (
          <li key={sensor.id} className="flex min-h-12 items-center gap-3 px-3 py-2">
            <SensorIcon name={sensor.name} />
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 font-medium [overflow-wrap:anywhere]">
              {sensor.name ?? t("sensor", { number: i + 1 })}
              {sensor.batteryLow && (
                <span className="inline-flex items-center gap-1 text-xs font-normal text-warning-strong">
                  <BatteryLow className="size-4" aria-hidden="true" />
                  {t("batteryLow")}
                </span>
              )}
            </span>
            {sensor.temperature !== undefined && <span className="tabular-nums">{formatNumber(sensor.temperature, locale, 1)}°</span>}
            <span className="w-12 text-right tabular-nums text-muted-foreground">{sensor.humidity !== undefined && t("percent", { value: sensor.humidity })}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
