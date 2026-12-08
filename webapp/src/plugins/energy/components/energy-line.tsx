"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { ChevronRight, Zap } from "lucide-react";
import { useEnergyConfig } from "@/hooks/use-home-assistant";
import { energyNowParts } from "../model";
import { useEnergyConfigured, useLiveEnergy } from "../use-live-energy";
import { EnergyNowLine } from "./energy-now-line";

export { useEnergyConfigured } from "../use-live-energy";

/**
 * What the house is doing right now, in one line of the Home screen's device
 * menu: the energy page's own line ("Solar 3.2 kW · Home 1.1 kW · Battery
 * 64%"), only what is known — a sensor without a reading drops out rather
 * than read 0, and a house where nothing reads is a dash. The whole line is
 * one link to /energy; `onNavigate` closes the menu on the way.
 *
 * It reads the family's one Home Assistant poll (`useLiveEnergy`), as the
 * cars line beside it does, so it asks nothing the menu has not asked already.
 */
export function EnergyLine({ onNavigate }: { onNavigate(): void }) {
  const t = useTranslations("energy");
  const configured = useEnergyConfigured();
  const config = useEnergyConfig();
  const { live } = useLiveEnergy(config, configured);
  if (!configured) return null;
  const known = energyNowParts(live).length > 0;
  return (
    <Link
      href="/energy"
      onClick={onNavigate}
      data-energy-line
      className="flex min-h-11 items-center gap-3 rounded-2xl border border-border bg-card px-4 py-2.5 text-card-foreground elev-sm transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Zap className="size-5 shrink-0 text-energy-solar" strokeWidth={1.75} aria-hidden="true" />
      {/* Its name for a screen reader: the figures alone do not say they are the house's energy. */}
      <span className="sr-only">{t("title")}</span>
      {known ? (
        <EnergyNowLine live={live} size="compact" className="min-w-0 flex-1" />
      ) : (
        <span className="min-w-0 flex-1 text-sm text-muted-foreground">—</span>
      )}
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </Link>
  );
}
