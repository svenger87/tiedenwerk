"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Settings, Sun, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { ErrorState } from "@/components/error-state";
import { EnergyFlow } from "@/components/home-assistant/energy-flow";
import {
  useHomeAssistantStatus,
  useEnergyConfig,
  useHomeAssistantEntityStates,
  useEnergyPeriodStats,
  useEnergySeries,
} from "@/hooks";
import { useCurrency } from "@/hooks/use-currency";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { useFamilyStore } from "@/stores/family-store";
import { isEnergyConfigured, livePowerEntityIds } from "@/plugins/energy/live-power";
import { liveEnergy } from "@/plugins/energy/model";
import { useEvChargingW } from "@/plugins/energy/use-ev-charging";
import { EnergyNowLine } from "./energy-now-line";
import { EnergyCharts, type TimePeriod } from "./energy-charts";
import {
  BatteryInsights,
  PeriodStatistics,
  QuickFigures,
  counterIds,
  enteredPrices,
  figureContext,
  totalsFromBuckets,
} from "./energy-figures";

const PERIODS: TimePeriod[] = ["today", "week", "month", "year"];

/** The midnight that starts today, ISO; moves on at midnight. */
function useDayStart(): string {
  const [day, setDay] = useState(() => new Date().toDateString());
  useEffect(() => {
    const interval = setInterval(() => {
      const now = new Date().toDateString();
      if (now !== day) setDay(now);
    }, 60_000);
    return () => clearInterval(interval);
  }, [day]);
  return useMemo(() => {
    const d = new Date(day);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString();
  }, [day]);
}

function TilesSkeleton({ count }: { count: number }) {
  return (
    <div className="grid grid-cols-2 gap-3" aria-hidden="true">
      {Array.from({ length: count }).map((_, i) => (
        <Skeleton key={i} className="h-[76px] rounded-2xl" />
      ))}
    </div>
  );
}

/**
 * /energy: what the house does right now (a line, then the flow of only what
 * the family has), the period's figures beside it on a landscape screen and
 * under it on a phone, then the charts, the rest of the period's figures and
 * the battery's. Money appears only where a price was entered, in the
 * family's currency.
 */
export function EnergyPage() {
  const t = useTranslations("energy");
  const locale = useIntlLocale();
  const queryClient = useQueryClient();
  const familyId = useFamilyStore((s) => s.family?.id);
  const { data: settings, isLoading: loadingSettings } = useHomeAssistantStatus();
  const energyConfig = useEnergyConfig();
  const { currency: householdCurrency } = useCurrency();
  const [period, setPeriod] = useState<TimePeriod>("today");
  const dayStart = useDayStart();

  const isConnected = !!settings?.url && !!settings?.access_token;
  // The navigation asks the same question (plugins/energy/live-power.ts).
  const isConfigured = isEnergyConfigured(energyConfig);
  const enabled = isConnected && isConfigured;
  const config = useMemo(() => energyConfig ?? {}, [energyConfig]);

  // Every live sensor, from the family's shared snapshot.
  const powerEntityIds = useMemo(() => livePowerEntityIds(config), [config]);
  const {
    data: powerEntities = [],
    isLoading: loadingLive,
    isFetching,
    refetch: refetchLive,
  } = useHomeAssistantEntityStates(powerEntityIds, enabled);
  const live = useMemo(
    () => liveEnergy(config, new Map(powerEntities.map((e) => [e.entity_id, e]))),
    [config, powerEntities],
  );
  const evW = useEvChargingW();

  // Today's totals are live (the history path); the other periods add up
  // the same day or month buckets the bars are drawn from.
  const isToday = period === "today";
  const counters = useMemo(() => counterIds(config), [config]);
  const todayStats = useEnergyPeriodStats(enabled ? config : undefined, "today");
  const periodSeries = useEnergySeries(isToday ? "week" : period, counters, { enabled: enabled && !isToday });
  const yesterdaySeries = useEnergySeries("yesterday", counters, { enabled: enabled && isToday });

  const prices = enteredPrices(config);
  const currency = config.currency?.trim() || householdCurrency;
  const totals = isToday
    ? todayStats.totals
    : totalsFromBuckets(config, periodSeries.data?.buckets ?? [], periodSeries.data?.missing);
  // Yesterday is the first of the two buckets; without it there is no trend.
  const yesterday =
    isToday && yesterdaySeries.data ? totalsFromBuckets(config, yesterdaySeries.data.buckets, yesterdaySeries.data.missing, 0) : undefined;
  const ctx = figureContext(totals, prices, currency, locale, yesterday);

  const statsFailed = isToday ? todayStats.error !== null : periodSeries.isError;
  const statsLoading = isToday ? todayStats.isLoading : periodSeries.isLoading;
  const retryStats = () => (isToday ? todayStats.refetch() : void periodSeries.refetch());

  const periodLabel =
    period === "today" ? t("periodToday") : period === "week" ? t("periodWeek") : period === "year" ? t("periodYear") : t("periodMonth");

  // The refresh button asks Home Assistant again for what the page shows:
  // the live states, the totals and the charts.
  const refresh = () => {
    void refetchLive();
    if (isToday) {
      todayStats.refetch();
      void queryClient.invalidateQueries({ queryKey: ["home-assistant-history-multi", familyId] });
    } else {
      void queryClient.invalidateQueries({ queryKey: ["ha-energy-series", familyId, period] });
    }
  };

  if (loadingSettings) {
    return (
      <div className="flex flex-col gap-6">
        <Skeleton className="h-80 w-full rounded-xl" />
        <TilesSkeleton count={4} />
      </div>
    );
  }

  if (!isConnected || !isConfigured) {
    const connected = isConnected;
    const Icon = connected ? Sun : Zap;
    return (
      <Card>
        <CardContent className="p-8 text-center">
          <Icon className="mx-auto mb-4 size-12 text-muted-foreground opacity-50" />
          <h2 className="mb-2 text-lg font-medium">{connected ? t("notConfiguredTitle") : t("notConnectedTitle")}</h2>
          <p className="mb-6 text-muted-foreground">{connected ? t("notConfiguredDescription") : t("notConnectedDescription")}</p>
          <Link href={connected ? "/settings/energy" : "/settings/homeassistant"}>
            <Button>
              <Settings className="mr-2 size-4" />
              {connected ? t("notConfiguredAction") : t("notConnectedAction")}
            </Button>
          </Link>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Landscape: the flow and the figures side by side, the charts below.
          The figures move into that column; they are not repeated (KB-37). */}
      <div data-testid="energy-top" className="grid gap-6 xl:grid-cols-2 xl:items-start">
        <Card data-testid="energy-flow-card">
          <CardContent className="flex flex-col gap-4 p-4 sm:p-6">
            <h2 className="text-lg font-medium">{t("nowHeading")}</h2>
            {loadingLive ? (
              <div data-testid="energy-live-loading" className="flex flex-col gap-4" aria-busy="true">
                <Skeleton className="h-7 w-3/4" />
                <Skeleton className="mx-auto aspect-[320/408] w-full max-w-lg rounded-xl xl:max-w-md" />
              </div>
            ) : (
              <>
                <EnergyNowLine live={live} size="page" />
                {/* Narrower beside the figures: at full column width its text outgrew the page's. */}
                <EnergyFlow live={live} evW={evW} className="xl:max-w-md" />
              </>
            )}
          </CardContent>
        </Card>

        <section data-testid="energy-figures" className="flex flex-col gap-4">
          <SegmentedControl value={period} onValueChange={(v) => setPeriod(v as TimePeriod)} className="h-auto w-full sm:w-auto sm:self-start" aria-label={t("periodAria")}>
            {PERIODS.map((p) => (
              <SegmentedControlItem key={p} value={p} className="min-h-11 flex-1 px-4">
                {p === "today" ? t("tabToday") : p === "week" ? t("tabWeek") : p === "month" ? t("tabMonth") : t("tabYear")}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          {statsFailed ? (
            <ErrorState className="py-6" message={t("statsLoadFailed")} onRetry={retryStats} />
          ) : statsLoading ? (
            <TilesSkeleton count={4} />
          ) : (
            <>
              <QuickFigures ctx={ctx} />
              <PeriodStatistics ctx={ctx} heading={t("statisticsHeading", { period: periodLabel })} />
            </>
          )}
        </section>
      </div>

      <EnergyCharts
        config={config}
        period={period}
        periodLabel={periodLabel}
        enabled={enabled}
        powerEntityIds={powerEntityIds}
        batterySoc={live.socPct}
        dayStart={dayStart}
      />

      {/* Not when the totals failed: the error above says so. */}
      {!statsFailed && !statsLoading && <BatteryInsights ctx={ctx} />}

      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto text-xs text-muted-foreground">{t("footerAutoRefresh")}</span>
        {isFetching && (
          <Badge variant="outline" className="text-xs">
            <RefreshCw className="mr-1 size-3 animate-spin" />
            {t("refreshingBadge")}
          </Badge>
        )}
        <Button variant="ghost" size="icon" className="size-11" onClick={refresh} disabled={isFetching} aria-label={t("refreshAria")}>
          <RefreshCw className={`size-5 ${isFetching ? "animate-spin" : ""}`} />
        </Button>
      </div>
    </div>
  );
}
