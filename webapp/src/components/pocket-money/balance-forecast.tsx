"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { TrendingUp } from "lucide-react";
import { projectBalance } from "@/lib/pocket-money/interest";
import { allowanceSchedule } from "@/lib/pocket-money/allowance";
import { useFamilyTime } from "@/hooks/use-family-time";
import type { PocketMoneyAccount } from "@/types/database";
import { formatCents } from "@/lib/pocket-money/format";
import { useIntlLocale } from "@/hooks/use-intl-locale";

const MILESTONES: ReadonlyArray<{ days: number; labelKey: string }> = [
  { days: 30, labelKey: "horizonOneMonth" },
  { days: 90, labelKey: "horizonThreeMonths" },
  { days: 180, labelKey: "horizonSixMonths" },
  { days: 365, labelKey: "horizonOneYear" },
];

export function BalanceForecast({ account }: { account: PocketMoneyAccount }) {
  const t = useTranslations("settings.pocketMoney");
  const intlLocale = useIntlLocale();
  const today = useFamilyTime().todayKey();
  const { currency, max_balance_eligible_cents: maxBalanceEligibleCents } = account;

  const snapshots = useMemo(
    () =>
      projectBalance({
        balanceCents: account.balance_cents,
        pendingInterestCents: account.pending_interest_cents,
        pendingInterestMicros: account.pending_interest_micros,
        maxBalanceEligibleCents: account.max_balance_eligible_cents,
        aprBps: account.apr_bps,
        allowanceCents: account.weekly_allowance_cents,
        schedule: allowanceSchedule(account),
        today,
        horizonDays: 365,
        milestoneDays: MILESTONES.map((m) => m.days),
      }),
    [account, today],
  );

  // Reflect the eligibility-cap reality: if the projection has been
  // running against the cap for a while, callers should know.
  const hitCap = snapshots.some(
    (s) => s.balanceCents >= maxBalanceEligibleCents,
  );

  return (
    <div className="rounded-lg border border-border bg-white/[0.02] p-3 space-y-2">
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <TrendingUp className="size-3.5" />
        <span>{t("forecastTitle")}</span>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {MILESTONES.map((m) => {
          const snap = snapshots.find((s) => s.day === m.days);
          return (
            <div
              key={m.days}
              className="rounded-md bg-white/[0.03] px-2 py-1.5 text-center"
            >
              <p className="text-3xs uppercase tracking-wide text-muted-foreground">
                {t(m.labelKey)}
              </p>
              <p className="text-sm font-semibold tabular-nums">
                {snap ? formatCents(snap.balanceCents, currency, intlLocale) : "—"}
              </p>
            </div>
          );
        })}
      </div>
      {hitCap && (
        <p className="text-2xs text-warning-strong">
          {t("forecastCapHint", {
            cap: formatCents(maxBalanceEligibleCents, currency, intlLocale),
          })}
        </p>
      )}
      <p className="text-3xs text-muted-foreground">
        {t("forecastDisclaimer")}
      </p>
    </div>
  );
}
