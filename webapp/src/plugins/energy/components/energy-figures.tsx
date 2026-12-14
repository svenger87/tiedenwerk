"use client";

import { TYPE } from "@/components/type-scale";
import { useTranslations } from "next-intl";
import { ArrowDownToLine, ArrowUpFromLine, Battery, BatteryCharging, Coins, Home, Leaf, PiggyBank, Sun, Zap, type LucideIcon } from "lucide-react";
import { ValueTile } from "@/components/home-assistant/entity-tile";
import { formatReading } from "@/lib/ha/reading";
import { formatPercent } from "./energy-now-line";
import { periodFigures, type PeriodFigures, type PeriodTotals } from "@/plugins/energy/model";
import type { SeriesBucket } from "@/plugins/energy/series";
import type { EnergyConfig } from "@/types/home-assistant";

const DASH = "—";

/**
 * Money as the household reads it: `Intl` currency formatting in the screen's
 * locale ("CHF 1.26" in de-CH, "1,26 €" in de-DE). A currency that is not an
 * ISO code (typed by hand) is written after the number as entered.
 */
export function formatEnergyMoney(value: number, currency: string, locale: string): string {
  const code = currency.trim();
  if (/^[A-Za-z]{3}$/.test(code)) {
    try {
      return new Intl.NumberFormat(locale, { style: "currency", currency: code.toUpperCase() }).format(value);
    } catch {
      // An unknown code: the plain form below.
    }
  }
  const number = value.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return code ? `${number} ${code}` : number;
}

/** The currency's own symbol or code, for a "CHF/kWh" beside a price field. */
export function currencySymbol(currency: string, locale: string): string {
  const code = currency.trim();
  if (!/^[A-Za-z]{3}$/.test(code)) return code;
  try {
    const part = new Intl.NumberFormat(locale, { style: "currency", currency: code.toUpperCase() })
      .formatToParts(0)
      .find((p) => p.type === "currency");
    return part?.value ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

export const formatKWh = (v: number | null, locale: string) =>
  v === null ? DASH : formatReading({ value: v, unit: "kWh" }, { digits: 1, locale });

export const formatPct = (v: number | null, locale: string) =>
  v === null ? DASH : formatPercent(Math.max(0, Math.min(100, v)), locale);

/** The energy counters, in the order of PeriodTotals. */
export function counterIds(config: EnergyConfig | null | undefined): string[] {
  if (!config) return [];
  return Array.from(
    new Set(
      [
        config.solar_energy_today,
        config.grid_import,
        config.grid_export,
        config.battery_energy_in,
        config.battery_energy_out,
        config.grid_to_battery_energy,
      ].filter((id): id is string => !!id),
    ),
  );
}

/**
 * A period's totals from day (or month) buckets: each counter's buckets
 * added up. Not configured stays `undefined`; a counter without a single
 * value in the window (or one Home Assistant keeps no statistics for) is
 * `null`, never 0. `only` limits the sum to one bucket — yesterday's.
 */
export function totalsFromBuckets(
  config: EnergyConfig | null | undefined,
  buckets: readonly SeriesBucket[],
  missing: readonly string[] = [],
  only?: number,
): PeriodTotals {
  const picked = only === undefined ? buckets : buckets.slice(only, only + 1);
  const of = (id: string | undefined): number | null | undefined => {
    if (!id) return undefined;
    if (missing.includes(id)) return null;
    let total: number | null = null;
    for (const b of picked) {
      const v = b.byId[id];
      if (typeof v === "number") total = (total ?? 0) + v;
    }
    return total;
  };
  return {
    solarKWh: of(config?.solar_energy_today),
    importKWh: of(config?.grid_import),
    exportKWh: of(config?.grid_export),
    batteryInKWh: of(config?.battery_energy_in),
    batteryOutKWh: of(config?.battery_energy_out),
    gridToBatteryKWh: of(config?.grid_to_battery_energy),
  };
}

export interface Prices {
  import: number | null;
  export: number | null;
}

/** The prices the family entered; absent is null (no money shown), 0 is a price. */
export function enteredPrices(config: EnergyConfig | null | undefined): Prices {
  const ok = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
  return { import: ok(config?.cost_per_kwh_import), export: ok(config?.cost_per_kwh_export) };
}

/** What every figure tile needs: the period's totals and figures, yesterday's when there is a trend, prices, currency. */
export interface FigureContext {
  totals: PeriodTotals;
  figures: PeriodFigures;
  /** Yesterday's figures, for the trend; undefined when not shown. */
  yesterday?: { totals: PeriodTotals; figures: PeriodFigures };
  prices: Prices;
  currency: string;
  locale: string;
}

interface Tile {
  key: string;
  icon: LucideIcon;
  label: string;
  value: string;
  detail?: string;
}

/** One column on a narrow phone (two would cut the labels), four across a portrait panel, two in the landscape side column. */
const IN_COLUMN = "grid-cols-1 min-[480px]:grid-cols-2 md:grid-cols-4 xl:grid-cols-2";
const FULL_WIDTH = "grid-cols-1 min-[480px]:grid-cols-2 md:grid-cols-4";

function Tiles({ tiles, testId, columns = IN_COLUMN }: { tiles: Tile[]; testId: string; columns?: string }) {
  if (tiles.length === 0) return null;
  return (
    <div data-testid={testId} className={`grid gap-3 ${columns}`}>
      {tiles.map((tile) => (
        <div key={tile.key} data-figure={tile.key}>
          <ValueTile
            icon={tile.icon}
            label={tile.label}
            value={tile.value}
            tone={tile.value === DASH ? "unknown" : "active"}
            size="regular"
            detail={tile.detail}
          />
        </div>
      ))}
    </div>
  );
}

/**
 * The headline figures beside the flow: solar, consumption, autarky and —
 * only with an import price — what the grid cost. On Today each says what
 * yesterday came to, when yesterday is known.
 */
export function QuickFigures({ ctx }: { ctx: FigureContext }) {
  const t = useTranslations("energy");
  const { totals, figures, yesterday, prices, currency, locale } = ctx;
  const trend = (value: number | null | undefined, format: (v: number) => string) =>
    yesterday && typeof value === "number" ? t("trendYesterday", { value: format(value) }) : undefined;
  const kwh = (v: number) => formatKWh(v, locale);
  const money = (v: number) => formatEnergyMoney(v, currency, locale);
  const tiles: Tile[] = [];
  if (totals.solarKWh !== undefined) {
    tiles.push({ key: "solar", icon: Sun, label: t("quickSolar"), value: formatKWh(totals.solarKWh, locale), detail: trend(yesterday?.totals.solarKWh, kwh) });
  }
  // Consumption and autarky need something to be the balance of.
  if (totals.solarKWh !== undefined || totals.importKWh !== undefined) {
    tiles.push({
      key: "consumption",
      icon: Home,
      label: t("quickConsumption"),
      value: formatKWh(figures.consumptionKWh === null ? null : Math.max(0, figures.consumptionKWh), locale),
      detail: trend(yesterday?.figures.consumptionKWh, (v) => kwh(Math.max(0, v))),
    });
    tiles.push({
      key: "autarky",
      icon: Leaf,
      label: t("quickAutarky"),
      value: formatPct(figures.autarkyPct, locale),
      detail: trend(yesterday?.figures.autarkyPct, (v) => formatPct(v, locale)),
    });
  }
  if (prices.import !== null && totals.importKWh !== undefined) {
    tiles.push({
      key: "cost",
      icon: Coins,
      label: t("quickCost"),
      value: figures.costImport === null ? DASH : money(figures.costImport),
      detail: trend(yesterday?.figures.costImport, money),
    });
  }
  return <Tiles tiles={tiles} testId="energy-quick-figures" />;
}

/** The rest of the period: the grid both ways, the battery, self-consumption, and money where a price says what it is worth. */
export function PeriodStatistics({ ctx, heading }: { ctx: FigureContext; heading: string }) {
  const t = useTranslations("energy");
  const { totals, figures, prices, currency, locale } = ctx;
  const money = (v: number | null) => (v === null ? DASH : formatEnergyMoney(v, currency, locale));
  const tiles: Tile[] = [];
  if (totals.importKWh !== undefined) tiles.push({ key: "import", icon: ArrowDownToLine, label: t("statGridImport"), value: formatKWh(totals.importKWh, locale) });
  if (totals.exportKWh !== undefined) tiles.push({ key: "export", icon: ArrowUpFromLine, label: t("statGridExport"), value: formatKWh(totals.exportKWh, locale) });
  if (totals.batteryInKWh !== undefined) tiles.push({ key: "batteryIn", icon: BatteryCharging, label: t("statBatteryCharged"), value: formatKWh(totals.batteryInKWh, locale) });
  if (totals.batteryOutKWh !== undefined) tiles.push({ key: "batteryOut", icon: Battery, label: t("statBatteryDischarged"), value: formatKWh(totals.batteryOutKWh, locale) });
  if (totals.solarKWh !== undefined) tiles.push({ key: "selfConsumption", icon: Sun, label: t("statSelfConsumption"), value: formatPct(figures.selfConsumptionPct, locale) });
  if (prices.import !== null && totals.solarKWh !== undefined) tiles.push({ key: "savings", icon: PiggyBank, label: t("statSavings"), value: money(figures.savings) });
  if (prices.export !== null && totals.exportKWh !== undefined) tiles.push({ key: "revenue", icon: Coins, label: t("statFeedInRevenue"), value: money(figures.revenueExport) });
  if (tiles.length === 0) return null;
  return (
    <section data-testid="energy-statistics">
      <h2 className={`mb-3 ${TYPE.section}`}>{heading}</h2>
      <Tiles tiles={tiles} testId="energy-statistics-tiles" />
    </section>
  );
}

/**
 * Where the battery's charge came from. Only with both a charged counter and
 * a grid-to-battery counter: without the second, "solar → battery" would be
 * a guess.
 */
export function BatteryInsights({ ctx }: { ctx: FigureContext }) {
  const t = useTranslations("energy");
  const { totals, prices, currency, locale } = ctx;
  if (totals.batteryInKWh === undefined || totals.gridToBatteryKWh === undefined) return null;
  const bIn = totals.batteryInKWh;
  const g2b = totals.gridToBatteryKWh;
  const solarToBattery = bIn === null || g2b === null ? null : Math.max(0, bIn - g2b);
  const ratio = bIn === null || solarToBattery === null || bIn <= 0 ? null : (solarToBattery / bIn) * 100;
  const tiles: Tile[] = [
    { key: "solarToBattery", icon: Sun, label: t("insightSolarToBattery"), value: formatKWh(solarToBattery, locale) },
    { key: "gridToBattery", icon: Zap, label: t("insightGridToBattery"), value: formatKWh(g2b, locale) },
    { key: "solarRatio", icon: BatteryCharging, label: t("insightSolarChargingRatio"), value: formatPct(ratio, locale) },
  ];
  if (prices.import !== null) {
    tiles.push({
      key: "gridChargingCost",
      icon: Coins,
      label: t("insightGridChargingCost"),
      value: g2b === null ? DASH : formatEnergyMoney(g2b * prices.import, currency, locale),
    });
  }
  return (
    <section data-testid="energy-insights">
      <h2 className={`mb-4 ${TYPE.section}`}>{t("insightsHeading")}</h2>
      <Tiles tiles={tiles} testId="energy-insights-tiles" columns={FULL_WIDTH} />
    </section>
  );
}

/** Figures for one period's totals at the entered prices. */
export function figureContext(
  totals: PeriodTotals,
  prices: Prices,
  currency: string,
  locale: string,
  yesterday?: PeriodTotals,
): FigureContext {
  return {
    totals,
    figures: periodFigures(totals, prices),
    yesterday: yesterday ? { totals: yesterday, figures: periodFigures(yesterday, prices) } : undefined,
    prices,
    currency,
    locale,
  };
}
