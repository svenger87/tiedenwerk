"use client";

import { useEffect, useMemo, useRef } from "react";
import { createChart, CandlestickSeries, type IChartApi, type ISeriesApi } from "lightweight-charts";
import type { Candle, Timeframe } from "@/lib/stonks/types";
import { chartFormatters, isIntraday } from "@/lib/stonks/chart-format";
import { useTimeFormat } from "@/hooks/use-time-format";
import { useFamilyDisplayZone } from "@/hooks/use-family-time";

interface Props {
  candles: Candle[];
  /** The range the candles were fetched for. */
  timeframe: Timeframe;
  height?: number;
}

/**
 * Wrapper around TradingView's lightweight-charts. Imperative API —
 * the chart instance lives in a ref and gets updated when `candles`
 * changes (rather than re-creating every render). React can't render
 * canvas directly so this is the conventional shape.
 */
export function CandleChart({ candles, timeframe, height = 400 }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const { clockLocale } = useTimeFormat();
  const timeZone = useFamilyDisplayZone();
  const intraday = isIntraday(timeframe);
  const write = useMemo(() => chartFormatters(clockLocale, timeZone, intraday), [clockLocale, timeZone, intraday]);

  useEffect(() => {
    if (!containerRef.current) return;
    const chart = createChart(containerRef.current, {
      height,
      layout: { background: { color: "transparent" } },
      timeScale: { secondsVisible: false },
      autoSize: true,
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#22c55e",
      downColor: "#ef4444",
      borderUpColor: "#22c55e",
      borderDownColor: "#ef4444",
      wickUpColor: "#22c55e",
      wickDownColor: "#ef4444",
    });
    // The canvas can't use the theme's variables, so it takes the resolved
    // colours of its own container, again whenever <html> changes palette or
    // light/dark.
    const applyTheme = () => {
      if (!containerRef.current) return;
      const { color, borderTopColor } = getComputedStyle(containerRef.current);
      chart.applyOptions({
        layout: { textColor: color },
        grid: { vertLines: { color: borderTopColor }, horzLines: { color: borderTopColor } },
      });
    };
    applyTheme();
    const themeWatch = new MutationObserver(applyTheme);
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    chartRef.current = chart;
    seriesRef.current = series;
    return () => {
      themeWatch.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [height]);

  useEffect(() => {
    chartRef.current?.applyOptions({
      timeScale: { timeVisible: intraday, tickMarkFormatter: write.tick },
      localization: { timeFormatter: write.time, priceFormatter: write.price },
    });
  }, [write, intraday, height]);

  useEffect(() => {
    if (!seriesRef.current) return;
    seriesRef.current.setData(
      candles.map((c) => ({
        time: c.time as never, // lightweight-charts UTCTimestamp brand
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );
    chartRef.current?.timeScale().fitContent();
  }, [candles]);

  return <div ref={containerRef} className="w-full border-border text-muted-foreground" style={{ height }} />;
}
