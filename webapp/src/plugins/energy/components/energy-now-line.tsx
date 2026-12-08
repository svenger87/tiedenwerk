"use client";

import { useTranslations } from "next-intl";
import { formatReading } from "@/lib/ha/reading";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { energyNowParts, type EnergyNowPart, type LiveEnergy } from "@/plugins/energy/model";
import { cn } from "@/lib/utils";

/** Watts as a person reads them: whole watts below 1 kW, then kW (and MW) with one decimal. */
export function formatPowerW(watts: number, locale: string): string {
  const abs = Math.abs(watts);
  if (abs >= 1_000_000) return formatReading({ value: watts / 1_000_000, unit: "MW" }, { digits: 1, locale });
  if (abs >= 1000) return formatReading({ value: watts / 1000, unit: "kW" }, { digits: 1, locale });
  return formatReading({ value: Math.round(watts), unit: "W" }, { digits: 0, locale });
}

/** A percentage in the locale's own style ("64%" in en, "64 %" in de): one style for the line, the flow and the tiles. */
export function formatPercent(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(value / 100);
}

type T = ReturnType<typeof useTranslations<"energy.now">>;

/** One part of the line, as text. */
export function nowPartText(part: EnergyNowPart, t: T, locale: string): string {
  const power = part.valueW !== undefined ? formatPowerW(part.valueW, locale) : null;
  switch (part.key) {
    case "solar":
      return t("solar", { power: power ?? "—" });
    case "home":
      return t("home", { power: power ?? "—" });
    case "grid":
      if (part.direction === "import") return t("importing", { power: power ?? "—" });
      if (part.direction === "export") return t("exporting", { power: power ?? "—" });
      return t("grid", { power: power ?? "—" });
    case "battery": {
      const bits: string[] = [];
      if (part.socPct !== undefined) bits.push(formatPercent(part.socPct, locale));
      if (part.direction === "charge" && power) bits.push(t("batteryCharging", { power }));
      else if (part.direction === "discharge" && power) bits.push(t("batteryDischarging", { power }));
      else if (part.socPct === undefined && power) bits.push(power);
      return t("battery", { detail: bits.join(", ") });
    }
  }
}

/**
 * What the house is doing right now, in one line: "Solar 3.2 kW · Home
 * 1.1 kW · Battery 64 % · Exporting 1.4 kW". Only what is known: a sensor
 * without a reading drops out of the line rather than reading 0. The energy
 * page puts it above the flow; the Home menu and the dashboard card use
 * `compact`; a designed Home's box uses `box`, the box's own text role, so
 * it scales with the box's text size.
 */
export function EnergyNowLine({ live, size, className }: { live: LiveEnergy; size: "page" | "compact" | "box"; className?: string }) {
  const t = useTranslations("energy.now");
  const locale = useIntlLocale();
  const parts = energyNowParts(live);
  if (parts.length === 0) return null;
  return (
    <p
      data-energy-now
      data-size={size}
      className={cn(
        "tabular-nums",
        size === "page" ? "text-lg font-medium leading-relaxed sm:text-xl" : size === "box" ? "home-body" : "text-sm",
        className,
      )}
    >
      {parts.map((part, i) => (
        <span key={part.key}>
          {i > 0 && (
            <span aria-hidden="true" className="text-muted-foreground">
              {" · "}
            </span>
          )}
          <span data-now-part={part.key} className="whitespace-nowrap">
            {nowPartText(part, t, locale)}
          </span>
        </span>
      ))}
    </p>
  );
}
