"use client";

import { TYPE } from "@/components/type-scale";
import { useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Battery, Loader2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { ErrorState } from "@/components/error-state";
import { PowerChart } from "@/components/home-assistant/power-chart";
import { EnergyChart, EnergyBars } from "@/components/home-assistant/energy-chart";
import { BatteryChart } from "@/components/home-assistant/battery-chart";
import { useMultiEntityHistory, useEnergySeries } from "@/hooks";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { useFamilyTimeZone } from "@/hooks/use-family-time";
import { formatPercent } from "./energy-now-line";
import { customPowerLines, energyChartLines, invertedIds, planSeries, SECOND_SHADE, SERIES_MAX_IDS } from "@/plugins/energy/series";
import { counterIds } from "./energy-figures";
import type { EnergyConfig } from "@/types/home-assistant";

export type TimePeriod = "today" | "week" | "month" | "year";
type ChartType = "power" | "energy";

const CHART_HEIGHT = 280;

function Placeholder({ children }: { children: ReactNode }) {
  return <div className="flex h-[280px] items-center justify-center text-muted-foreground">{children}</div>;
}

/**
 * The ids of the page's one statistics request per period and the lines the
 * bars draw (series.ts planSeries). The figures and the charts both call
 * this, so the same query key reaches TanStack Query from both.
 */
export function useEnergySeriesPlan(config: EnergyConfig) {
  const t = useTranslations("energy");
  return useMemo(() => {
    const lines = energyChartLines(config, {
      solar: t("chartLineSolarYield"),
      gridImport: t("chartLineGridImport"),
      gridExport: t("chartLineGridExport"),
      batteryIn: t("chartLineBatteryCharged"),
      batteryOut: t("chartLineBatteryDischarged"),
    });
    return planSeries(counterIds(config), lines);
  }, [config, t]);
}

/**
 * The charts under the figures. Today is raw history (power, or the day's
 * energy, and the battery's charge); week, month and year are day or month
 * bars from Home Assistant's long-term statistics — a month of raw states for
 * chatty sensors was the slow part of this page.
 */
export function EnergyCharts({
  config,
  period,
  periodLabel,
  enabled,
  powerEntityIds,
  batterySoc,
  dayStart,
}: {
  config: EnergyConfig;
  period: TimePeriod;
  periodLabel: string;
  enabled: boolean;
  powerEntityIds: string[];
  batterySoc: number | null;
  /** Local midnight, ISO: the start of Today's raw history. */
  dayStart: string;
}) {
  const t = useTranslations("energy");
  const intlLocale = useIntlLocale();
  const [chartType, setChartType] = useState<ChartType>("power");
  const isToday = period === "today";

  const customPower = useMemo(() => customPowerLines(config), [config]);
  // power_chart_entities, when set, are the lines; otherwise the sensors.
  const powerChartIds = useMemo(
    () => (customPower ? customPower.map((l) => l.entityId) : powerEntityIds),
    [customPower, powerEntityIds],
  );

  const power = useMultiEntityHistory(powerChartIds, dayStart, undefined, {
    enabled: isToday && enabled && powerChartIds.length > 0,
    significantChangesOnly: false,
  });

  const socIds = useMemo(() => (config.battery_soc ? [config.battery_soc] : []), [config.battery_soc]);
  const soc = useMultiEntityHistory(socIds, dayStart, undefined, {
    enabled: isToday && enabled && socIds.length > 0,
    significantChangesOnly: false,
  });

  const { chartIds: seriesIds, lines: energyLines, drawn: barLines, leftOut } = useEnergySeriesPlan(config);
  // Today's raw history has no limit on lines; only the bars' request does.
  const energyChartIds = useMemo(() => energyLines.map((l) => l.entityId), [energyLines]);
  const zone = useFamilyTimeZone();

  const series = useEnergySeries(isToday ? "week" : period, seriesIds, { enabled: !isToday && enabled });

  const energy = useMultiEntityHistory(energyChartIds, dayStart, undefined, {
    enabled: isToday && enabled && energyChartIds.length > 0,
    significantChangesOnly: false,
  });

  const loading = <Placeholder><Loader2 className="mr-2 size-5 animate-spin" />{t("chartLoading", { period: periodLabel.toLowerCase() })}</Placeholder>;
  const noData = <Placeholder>{t("chartNoData")}</Placeholder>;
  const failed = (retry: () => void) => <ErrorState className="h-[280px] py-0" message={t("historyLoadFailed")} onRetry={retry} />;

  // Only what the bars draw: a counter that is a figure but not a line has nothing to say here.
  const barIds = new Set(barLines.map((l) => l.entityId));
  const missingBars = (series.data?.missing ?? []).filter((id) => barIds.has(id));
  const missingHint =
    series.data && missingBars.length > 0 ? (
      <p className="mt-2 text-xs text-muted-foreground">
        {t("chartNoLongTermStats", {
          names: missingBars.map((id) => energyLines.find((l) => l.entityId === id)?.label ?? id).join(", "),
        })}
      </p>
    ) : null;

  const leftOutHint =
    leftOut > 0 ? (
      <p data-testid="energy-lines-left-out" className="mt-2 text-xs text-muted-foreground">
        {t("chartLinesLeftOut", { count: leftOut, max: SERIES_MAX_IDS })}
      </p>
    ) : null;

  const defaultPowerLines = [
    ...(config.solar_power ? [{ entityId: config.solar_power, label: t("chartLineSolar"), color: "hsl(var(--energy-solar))" }] : []),
    ...(config.home_consumption
      ? [{ entityId: config.home_consumption, label: t("chartLineConsumption"), color: "hsl(var(--energy-consumption))", dashed: true }]
      : []),
    ...(config.home_consumption && config.solar_power
      ? [
          {
            entityId: "calculated_grid_import",
            label: t("chartLineGridImport"),
            color: "hsl(var(--energy-grid))",
            calculated: {
              type: "grid_import" as const,
              homeConsumption: config.home_consumption,
              solar: config.solar_power,
              battery: config.battery_power || "",
            },
          },
        ]
      : []),
    ...(config.grid_export_power ? [{ entityId: config.grid_export_power, label: t("chartLineGridExport"), color: SECOND_SHADE.grid }] : []),
    ...(config.battery_power ? [{ entityId: config.battery_power, label: t("chartLineBattery"), color: "hsl(var(--energy-battery))" }] : []),
  ];

  let body: ReactNode;
  if (isToday && chartType === "power") {
    body = power.isLoading ? loading
      : power.isError ? failed(() => void power.refetch())
      : (power.data ?? []).length > 0 ? <PowerChart histories={power.data!} lines={customPower ?? defaultPowerLines} invertIds={invertedIds(config)} period={period} height={CHART_HEIGHT} />
      : noData;
  } else if (isToday) {
    body = energy.isLoading ? loading
      : energy.isError ? failed(() => void energy.refetch())
      : (energy.data ?? []).length > 0 ? <><EnergyChart histories={energy.data!} lines={energyLines} period={period} height={CHART_HEIGHT} /></>
      : noData;
  } else {
    const hasBars = series.data?.buckets.some((b) => barLines.some((l) => b.byId[l.entityId] != null));
    body = series.isLoading ? loading
      : series.isError ? failed(() => void series.refetch())
      : (
        <>
          {hasBars ? <EnergyBars buckets={series.data!.buckets} lines={barLines} zone={zone} granularity={period === "year" ? "month" : "day"} height={CHART_HEIGHT} /> : noData}
          {missingHint}
          {leftOutHint}
        </>
      );
  }

  return (
    <Card data-testid="energy-charts">
      <CardContent className="p-4 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className={TYPE.section}>{isToday && chartType === "power" ? t("chartPowerHeading") : t("chartEnergyHeading")}</h2>
          {isToday && (
            <SegmentedControl value={chartType} onValueChange={(v) => setChartType(v as ChartType)} className="h-auto" aria-label={t("chartTypeAria")}>
              <SegmentedControlItem value="power" className="min-h-11 px-4">{t("chartTabPower")}</SegmentedControlItem>
              <SegmentedControlItem value="energy" className="min-h-11 px-4">{t("chartTabEnergy")}</SegmentedControlItem>
            </SegmentedControl>
          )}
        </div>

        {body}

        {isToday && config.battery_soc && (soc.data ?? []).length > 0 && (
          <div className="mt-6 border-t border-border/50 pt-6">
            <div className="mb-3 flex items-center gap-2">
              <Battery className="size-4 text-energy-battery" />
              <h3 className={TYPE.subheading}>{t("batteryHeading")}</h3>
              {batterySoc !== null && (
                <span className="ml-auto text-xs text-muted-foreground">{t("batteryCurrent", { soc: formatPercent(batterySoc, intlLocale) })}</span>
              )}
            </div>
            <BatteryChart history={soc.data![0]} period={period} height={120} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
