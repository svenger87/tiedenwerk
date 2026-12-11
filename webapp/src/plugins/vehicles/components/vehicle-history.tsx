"use client";

import { TYPE } from "@/components/type-scale";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Battery, Coins, Loader2, Zap } from "lucide-react";
import { Card } from "@/components/ui/card";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { PowerChart } from "@/components/home-assistant/power-chart";
import { BatteryChart } from "@/components/home-assistant/battery-chart";
import { StatisticsCard, StatisticsGrid } from "@/components/home-assistant/statistics-card";
import { HISTORY_END_NOW, useMultiEntityHistory } from "@/hooks/use-home-assistant";
import { useCurrency } from "@/hooks/use-currency";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import type { VehicleConfig } from "../config";
import { formatReading, READING_DIGITS } from "../entity-read";
import type { VehicleReadings } from "../readings";

type TimePeriod = "today" | "week" | "month";

/** The start of the period, in the screen's own time zone. */
function periodStart(period: TimePeriod, day: string): string {
  const now = new Date(day);
  if (period === "today") return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  if (period === "month") return new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
  const monday = new Date(now);
  const weekday = monday.getDay();
  monday.setDate(monday.getDate() - (weekday === 0 ? 6 : weekday - 1));
  monday.setHours(0, 0, 0, 0);
  return monday.toISOString();
}

/**
 * A price as the household reads it: in its currency when that is an ISO
 * code, otherwise (a config written with "€" before currencies were codes)
 * the number and the symbol as entered.
 */
function formatMoney(value: number, currency: string, locale: string): string {
  if (/^[A-Za-z]{3}$/.test(currency)) {
    try {
      return new Intl.NumberFormat(locale, { style: "currency", currency: currency.toUpperCase() }).format(value);
    } catch {
      // An unknown code: fall through to the plain form.
    }
  }
  const number = value.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency ? `${number} ${currency}` : number;
}

/** The price per kWh the household entered; `undefined` when none (no cost is shown then). */
function enteredPrice(raw: unknown): number | undefined {
  const value = typeof raw === "string" ? Number.parseFloat(raw) : raw;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * What a car has done: this charging session's energy and, when the
 * household entered a price, its cost; and the charging power and battery
 * over today, the week or the month, when Home Assistant keeps their
 * history. Without history there is no chart section at all, rather than an
 * empty frame saying so.
 *
 * `refreshToken` changes when the card's refresh button is pressed: the
 * charts are asked again with the states.
 */
export function VehicleHistory({
  config,
  readings: r,
  enabled,
  refreshToken,
}: {
  config: VehicleConfig;
  readings: VehicleReadings;
  enabled: boolean;
  refreshToken: number;
}) {
  const t = useTranslations("vehicles.card");
  const intlLocale = useIntlLocale();
  const { currency: familyCurrency } = useCurrency();
  const [period, setPeriod] = useState<TimePeriod>("today");

  // The day rolls over on a screen that stays on: today's window moves with it.
  const [day, setDay] = useState(() => new Date().toDateString());
  useEffect(() => {
    const tick = setInterval(() => {
      const now = new Date().toDateString();
      setDay((was) => (was === now ? was : now));
    }, 60_000);
    return () => clearInterval(tick);
  }, []);

  const powerId = config.charging_rate || config.charger_power || undefined;
  const chartIds = useMemo(() => [powerId, config.battery_level].filter((id): id is string => !!id), [powerId, config.battery_level]);
  const socIds = useMemo(() => (config.battery_level ? [config.battery_level] : []), [config.battery_level]);
  const start = useMemo(() => periodStart(period, day), [period, day]);
  // Today's window is the whole day; a week's or a month's ends at the moment
  // each fetch is made, so the minute refetch moves it along.
  const end = period === "today" ? undefined : HISTORY_END_NOW;

  const chart = useMultiEntityHistory(chartIds, start, end, {
    enabled: enabled && chartIds.length > 0,
    significantChangesOnly: false,
  });
  const soc = useMultiEntityHistory(socIds, start, end, {
    enabled: enabled && socIds.length > 0,
    significantChangesOnly: false,
  });
  const { refetch: refetchChart } = chart;
  const { refetch: refetchSoc } = soc;
  useEffect(() => {
    if (refreshToken === 0) return;
    if (chartIds.length > 0) void refetchChart();
    if (socIds.length > 0) void refetchSoc();
    // Only a press of the refresh button asks again; the ids are read as they are then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  const chartHistory = chart.data ?? [];
  const socHistory = soc.data ?? [];
  const hasPoints = (list: typeof chartHistory) => list.some((h) => (h?.history?.length ?? 0) > 0);
  const loading = chart.isLoading || soc.isLoading;
  const hasHistory = hasPoints(chartHistory) || hasPoints(socHistory);
  // Once a period showed history, the section stays while another period is
  // picked, so the tabs do not vanish under the finger.
  const [seenHistory, setSeenHistory] = useState(false);
  if (hasHistory && !seenHistory) setSeenHistory(true);

  const price = enteredPrice(config.cost_per_kwh);
  const currency = (typeof config.currency === "string" && config.currency.trim()) || familyCurrency;
  const energy = config.charge_energy_added ? r.energyAdded : null;
  const showStats = Boolean(config.charge_energy_added);

  const periodLabel = period === "today" ? t("periodToday") : period === "week" ? t("periodWeek") : t("periodMonth");

  return (
    <>
      {showStats && (
        <section aria-label={t("sessionHeading")} data-testid="vehicle-session">
          <h2 className={`mb-3 ${TYPE.section}`}>{t("sessionHeading")}</h2>
          <StatisticsGrid columns={2}>
            <StatisticsCard
              title={t("statSessionEnergy")}
              value={formatReading(energy, { digits: READING_DIGITS.energy, locale: intlLocale })}
              icon={<Zap className="size-4" />}
              color="grid"
            />
            {price !== undefined && (
              <StatisticsCard
                title={t("statSessionCost")}
                value={energy ? formatMoney(energy.value * price, currency, intlLocale) : "—"}
                icon={<Coins className="size-4" />}
                color="danger"
              />
            )}
          </StatisticsGrid>
        </section>
      )}

      {enabled && chartIds.length > 0 && (hasHistory || seenHistory) && (
        <Card data-testid="vehicle-history">
          <div className="p-4 sm:p-6">
            <div className="mb-4 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <h2 className={TYPE.section}>{t("chargingChartHeading")}</h2>
              <SegmentedControl value={period} onValueChange={(v) => setPeriod(v as TimePeriod)}>
                <SegmentedControlItem value="today" className="min-h-11 text-xs">
                  {t("tabToday")}
                </SegmentedControlItem>
                <SegmentedControlItem value="week" className="min-h-11 text-xs">
                  {t("tabWeek")}
                </SegmentedControlItem>
                <SegmentedControlItem value="month" className="min-h-11 text-xs">
                  {t("tabMonth")}
                </SegmentedControlItem>
              </SegmentedControl>
            </div>

            {loading ? (
              <div className="flex h-[280px] items-center justify-center text-muted-foreground">
                <Loader2 className="mr-2 size-5 animate-spin" />
                {t("chartLoading", { period: periodLabel.toLowerCase() })}
              </div>
            ) : powerId && hasPoints(chartHistory) ? (
              <PowerChart
                histories={chartHistory}
                lines={[{ entityId: powerId, label: t("chartLineChargingPower"), color: "#3b82f6" }]}
                period={period}
                height={280}
                unitKw
                curveType="stepAfter"
                aggregation="max"
              />
            ) : !hasHistory ? (
              <div className="flex h-[120px] items-center justify-center text-muted-foreground">{t("chartNoData")}</div>
            ) : null}

            {config.battery_level && hasPoints(socHistory) && (
              <div className="mt-6 border-t border-border/50 pt-6">
                <div className="mb-3 flex items-center gap-2">
                  <Battery className="size-4 text-energy-battery" />
                  <h3 className={TYPE.subheading}>{t("batteryHeading")}</h3>
                </div>
                <BatteryChart history={socHistory[0]} period={period} height={120} />
              </div>
            )}
          </div>
        </Card>
      )}
    </>
  );
}
