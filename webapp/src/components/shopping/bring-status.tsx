"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { AlertTriangle, Check, Loader2 } from "lucide-react";
import { useTimeFormat } from "@/hooks/use-time-format";
import { useFamilyDisplayZone } from "@/hooks/use-family-time";
import type { BringState } from "./use-bring-link";

/**
 * The Bring! line under the shopping list's title: the last real result of
 * a sync — "Bring! · synchronisiert 14:02" — or what is wrong, linking to
 * Settings → Bring! where it can be put right. Nothing when Bring! is not
 * connected; the page's menu offers to connect it.
 */
export function BringStatus({ state }: { state: BringState }) {
  const t = useTranslations("shopping.bring");
  const { clockLocale } = useTimeFormat();
  const timeZone = useFamilyDisplayZone();

  if (state.kind === "off") return null;

  if (state.kind === "syncing") {
    return (
      <span className="inline-flex items-center gap-1.5 text-muted-foreground" data-testid="bring-status" data-state="syncing">
        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
        {t("syncing")}
      </span>
    );
  }

  if (state.kind === "ok") {
    let time = "";
    try {
      time = new Intl.DateTimeFormat(clockLocale, { hour: "2-digit", minute: "2-digit", timeZone }).format(state.at);
    } catch {
      // An unknown time zone: the family's clock is unavailable, the device's will do.
      time = new Intl.DateTimeFormat(clockLocale, { hour: "2-digit", minute: "2-digit" }).format(state.at);
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-success-strong" data-testid="bring-status" data-state="ok">
        <Check className="size-3.5" aria-hidden="true" />
        {t("ok", { time })}
      </span>
    );
  }

  const message = state.kind === "signin" ? t("signIn") : state.kind === "nolist" ? t("noList") : t("unreachable");
  return (
    <Link
      href="/settings/bring"
      className="inline-flex min-h-11 items-center gap-1.5 font-medium text-warning-strong underline-offset-4 hover:underline sm:min-h-0"
      data-testid="bring-status"
      data-state={state.kind}
    >
      <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
      {message}
    </Link>
  );
}
