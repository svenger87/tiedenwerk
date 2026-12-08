"use client";

import { BatteryMedium, Sun, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { cn } from "@/lib/utils";
import { formatPercent } from "./energy-now-line";

/**
 * Today's solar and the battery's charge, the two figures Home shows beside
 * the "right now" line (the designed Home's box and the dashboard's card).
 * A figure whose sensor is not configured (`undefined`) is not drawn; one
 * without a reading (`null`) is "—", never 0.
 */
export function EnergyHomeFigures({
  solarTodayKWh,
  socPct,
  labels,
  icons,
  valueClassName,
  unitClassName,
  labelClassName,
  iconClassName,
  className,
}: {
  solarTodayKWh: number | null | undefined;
  socPct: number | null | undefined;
  labels: boolean;
  icons: boolean;
  valueClassName: string;
  unitClassName: string;
  labelClassName: string;
  iconClassName: string;
  className?: string;
}) {
  const t = useTranslations("energy.box");
  const locale = useIntlLocale();
  if (solarTodayKWh === undefined && socPct === undefined) return null;
  const kwh =
    typeof solarTodayKWh === "number"
      ? solarTodayKWh.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
      : null;
  return (
    <div className={cn("flex items-end justify-between gap-[0.6em]", className)}>
      {solarTodayKWh !== undefined && (
        <Figure
          figure="solarToday"
          icon={icons ? Sun : null}
          iconClassName={cn(iconClassName, "text-energy-solar")}
          label={labels ? t("solarToday") : null}
          labelClassName={labelClassName}
          valueClassName={valueClassName}
        >
          {kwh === null ? (
            "—"
          ) : (
            <>
              {kwh}
              <span className={unitClassName}> kWh</span>
            </>
          )}
        </Figure>
      )}
      {socPct !== undefined && (
        <Figure
          figure="battery"
          icon={icons ? BatteryMedium : null}
          iconClassName={cn(iconClassName, "text-energy-battery")}
          label={labels ? t("battery") : null}
          labelClassName={labelClassName}
          valueClassName={valueClassName}
          end={solarTodayKWh !== undefined}
        >
          {socPct === null ? "—" : formatPercent(socPct, locale)}
        </Figure>
      )}
    </div>
  );
}

function Figure({
  figure,
  icon: Icon,
  iconClassName,
  label,
  labelClassName,
  valueClassName,
  end,
  children,
}: {
  figure: "solarToday" | "battery";
  icon: LucideIcon | null;
  iconClassName: string;
  label: string | null;
  labelClassName: string;
  valueClassName: string;
  end?: boolean;
  children: React.ReactNode;
}) {
  return (
    // Each figure keeps its width: two that do not fit side by side overflow the row (a box drops detail for that), never overlap.
    <div className={cn("shrink-0", end && "text-right")}>
      <p className={cn("flex items-center gap-[0.3em] whitespace-nowrap", end && "justify-end")}>
        {Icon && <Icon className={iconClassName} strokeWidth={1.75} aria-hidden="true" />}
        <span data-figure={figure} className={cn("font-semibold leading-none tabular-nums", valueClassName)}>
          {children}
        </span>
      </p>
      {label && <p className={cn("whitespace-nowrap text-muted-foreground", labelClassName)}>{label}</p>}
    </div>
  );
}
