"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { TrendingUp, TrendingDown, Minus, LineChart } from "lucide-react";
import type { Ticker } from "@/types/database";
import type { Timeframe } from "@/lib/stonks/types";
import { useQuotes, useChart } from "@/hooks/use-stonks";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { StonksDriver } from "./types";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { formatNumber } from "@/i18n/format-number";

// The driver also draws the Home widget; the charting library comes only with the ticker's own page.
const CandleChart = dynamic(() => import("@/components/stonks/candle-chart").then((m) => m.CandleChart), {
  ssr: false,
  loading: () => <Skeleton className="h-[400px] w-full" />,
});

const TIMEFRAMES: Timeframe[] = ["1d", "1w", "1m", "3m", "1y", "max"];

/** `locale` is the screen's Intl tag (useIntlLocale()); without one the browser's own language decided. */
export function formatPrice(n: number, currency: string | null, locale?: string): string {
  const normalized = currency?.toUpperCase() ?? null;
  try {
    return new Intl.NumberFormat(locale, {
      style: normalized ? "currency" : "decimal",
      currency: normalized ?? undefined,
      maximumFractionDigits: 2,
    }).format(n);
  } catch {
    // Yahoo sometimes returns non-ISO codes (e.g. "GBp" for LSE pence).
    // Fall back to decimal + the raw code so the user still sees a price.
    return `${formatNumber(n, locale, 2)} ${currency ?? ""}`.trim();
  }
}

/** "+1.25%", "+1,25 %", "+1.25%": signed, two decimals, in the screen's way of writing numbers. */
export function formatPercent(n: number, locale?: string): string {
  return new Intl.NumberFormat(locale, {
    style: "percent",
    signDisplay: "exceptZero",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n / 100);
}

export function changeColor(delta: number): string {
  if (delta > 0) return "text-success-strong";
  if (delta < 0) return "text-destructive";
  return "text-muted-foreground";
}

export function ChangeIcon({ delta, className }: { delta: number; className?: string }) {
  if (delta > 0) return <TrendingUp className={className} />;
  if (delta < 0) return <TrendingDown className={className} />;
  return <Minus className={className} />;
}

function YahooFinanceCard({ ticker }: { ticker: Ticker }) {
  const t = useTranslations("stonks.drivers.yahoo-finance");
  const intlLocale = useIntlLocale();
  const tCommon = useTranslations("stonks");
  const [timeframe, setTimeframe] = useState<Timeframe>("1d");
  const { data: quotes = [], isPending: quotesLoading } = useQuotes([ticker.symbol]);
  const retry = useTranslations("components");
  const { data: candles = [], isPending: chartLoading, refetch, isFetching } = useChart(ticker.symbol, timeframe);

  const quote = quotes[0];

  return (
    <div className="space-y-6">
      <Card className="p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm text-muted-foreground">{quote?.shortName ?? ticker.symbol}</p>
            <h2 className="text-3xl font-bold flex items-baseline gap-2">
              <span>{ticker.nickname ?? ticker.symbol}</span>
              {quote?.exchange && (
                <Badge variant="outline" className="text-xs">{quote.exchange}</Badge>
              )}
            </h2>
          </div>
          {quote?.marketState && (
            <Badge
              variant="outline"
              className={
                quote.marketState === "REGULAR"
                  ? "border-success/50 text-success-strong"
                  : "text-muted-foreground"
              }
            >
              {tCommon(`marketState.${quote.marketState.toLowerCase()}` as never)}
            </Badge>
          )}
        </div>

        {quotesLoading ? (
          <Skeleton className="h-12 w-48 mt-4" />
        ) : quote ? (
          <div className="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <p className="text-4xl font-bold">{formatPrice(quote.price, quote.currency, intlLocale)}</p>
            <div className={`flex items-center gap-1 ${changeColor(quote.change)}`}>
              <ChangeIcon delta={quote.change} className="size-5" />
              <span className="text-lg font-semibold">{formatPrice(quote.change, quote.currency, intlLocale)}</span>
              <span className="text-base">({formatPercent(quote.changePercent, intlLocale)})</span>
            </div>
          </div>
        ) : (
          <p className="mt-4 text-sm text-muted-foreground">{t("quoteUnavailable")}</p>
        )}
      </Card>

      <Card className="p-4">
        {/* Six equal parts of the card's width: at their natural width the six
            ranges ran 76 px past a 320 px phone screen. */}
        <SegmentedControl aria-label={tCommon("timeframeLabel")} value={timeframe} onValueChange={(v) => setTimeframe(v as Timeframe)} className="mb-4 flex w-full">
          {TIMEFRAMES.map((tf) => (
            <SegmentedControlItem key={tf} value={tf} className="min-w-0 flex-1 px-1">
              {tCommon(`timeframe.${tf}` as never)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        {chartLoading ? (
          <Skeleton className="h-[400px] w-full" />
        ) : candles.length > 0 ? (
          <CandleChart candles={candles} timeframe={timeframe} height={400} />
        ) : (
          <div className="flex min-h-40 flex-col items-center justify-center gap-3 text-muted-foreground">
            {t("chartUnavailable")}
            <Button variant="outline" disabled={isFetching} onClick={() => void refetch()}>{retry("retry")}</Button>
          </div>
        )}
      </Card>
    </div>
  );
}

function YahooFinanceWidgetCard({ ticker }: { ticker: Ticker }) {
  const t = useTranslations("stonks.drivers.yahoo-finance");
  const intlLocale = useIntlLocale();
  const { data: quotes = [], isPending } = useQuotes([ticker.symbol]);
  const quote = quotes[0];

  if (isPending) {
    return (
      <Card className="p-4">
        <Skeleton className="h-4 w-24 mb-2" />
        <Skeleton className="h-8 w-32" />
      </Card>
    );
  }

  if (!quote) {
    return (
      <Card className="p-4">
        <p className="text-sm text-muted-foreground">{ticker.symbol}</p>
        <p className="text-xs text-muted-foreground">{t("quoteUnavailable")}</p>
      </Card>
    );
  }

  return (
    <Card className="p-4 space-y-1">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">{ticker.nickname ?? ticker.symbol}</p>
        <ChangeIcon delta={quote.change} className={`size-4 ${changeColor(quote.change)}`} />
      </div>
      <p className="text-2xl font-bold">{formatPrice(quote.price, quote.currency, intlLocale)}</p>
      <p className={`text-sm ${changeColor(quote.change)}`}>{formatPercent(quote.changePercent, intlLocale)}</p>
    </Card>
  );
}

function YahooFinanceConfigForm({
  ticker,
  onChange,
}: {
  ticker: Ticker;
  onChange: (patch: { nickname?: string | null; color?: string | null }) => void;
}) {
  const t = useTranslations("settings.stonks");
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor={`${ticker.id}-nickname`}>{t("nicknameLabel")}</Label>
        <Input
          id={`${ticker.id}-nickname`}
          defaultValue={ticker.nickname ?? ""}
          placeholder={ticker.symbol}
          onBlur={(e) => onChange({ nickname: e.target.value.trim() || null })}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${ticker.id}-color`}>{t("colorLabel")}</Label>
        <Input
          id={`${ticker.id}-color`}
          type="color"
          defaultValue={ticker.color ?? "#22c55e"}
          onBlur={(e) => onChange({ color: e.target.value })}
          className="w-16 h-8 p-1"
        />
      </div>
    </div>
  );
}

export const yahooFinanceDriver: StonksDriver = {
  id: "yahoo-finance",
  displayNameKey: "yahoo-finance",
  icon: LineChart,
  Card: YahooFinanceCard,
  WidgetCard: YahooFinanceWidgetCard,
  ConfigForm: YahooFinanceConfigForm,
};
