"use client";

import Image from "next/image";
import { useTranslations } from "next-intl";
import { Clock, MoreVertical, Pencil, Star, Trash2 } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Progress } from "@/components/ui/progress";
import { formatCents } from "@/lib/pocket-money/format";
import type { PocketMoneyGoal } from "@/types/database";
import { useIntlLocale } from "@/hooks/use-intl-locale";

interface Props {
  goal: PocketMoneyGoal;
  currentBalanceCents: number;
  currency: string;
  variant?: "primary" | "secondary";
  onReadyToBuy?: () => void;
  /** Allowance amount + cadence, used for the "N more allowances" hint. */
  allowanceCents?: number;
  allowanceIntervalDays?: number;
  onEdit?: () => void;
  onDelete?: () => void;
  onMakePrimary?: () => void;
  /** A request for this goal waits for a parent: "Angefragt" instead of asking again. */
  requested?: boolean;
  /** The request is on its way: the button does nothing more until it is answered. */
  asking?: boolean;
}

export function GoalCard({
  goal,
  currentBalanceCents,
  currency,
  variant = "secondary",
  onReadyToBuy,
  allowanceCents = 0,
  allowanceIntervalDays = 7,
  onEdit,
  onDelete,
  onMakePrimary,
  requested = false,
  asking = false,
}: Props) {
  const t = useTranslations("pocketMoney");
  const intlLocale = useIntlLocale();
  // A zero or negative target would divide by zero and render Infinity%.
  const target = Math.max(1, goal.target_amount_cents);
  const pct = Math.min(100, Math.floor((currentBalanceCents * 100) / target));
  const reached = currentBalanceCents >= goal.target_amount_cents;
  const remainingCents = Math.max(0, goal.target_amount_cents - currentBalanceCents);

  // How many more allowances until it's affordable. This is the question
  // a child actually asks ("how long until I can buy it?") and the
  // percentage alone doesn't answer it. Interest is ignored: it would
  // shorten the estimate slightly, and promising sooner than reality
  // delivers is the wrong direction to be wrong in.
  const allowancesToGo =
    !reached && allowanceCents > 0 ? Math.ceil(remainingCents / allowanceCents) : null;

  return (
    <div
      className={variant === "primary" ? "rounded-2xl border-2 border-month-primary p-4 space-y-3" : "rounded-xl border border-border p-3 space-y-2"}
      data-testid="goal-card"
      data-goal={goal.id}
    >
      <div className="flex items-center gap-3">
        {goal.image_url && (
          <Image
            src={goal.image_url}
            alt=""
            width={variant === "primary" ? 80 : 48}
            height={variant === "primary" ? 80 : 48}
            className="rounded object-cover shrink-0"
            unoptimized
          />
        )}
        <div className="min-w-0 flex-1">
          {/* The whole name, on two lines if it needs them: "Fahrradklinge…" told a child nothing. */}
          <p className="line-clamp-2 break-words text-base font-medium">
            {goal.name}
          </p>
          <p className="text-sm text-muted-foreground" id={`goal-${goal.id}-progress`}>
            {formatCents(Math.min(currentBalanceCents, goal.target_amount_cents), currency, intlLocale)} {t("ofTotal")}{" "}
            {formatCents(goal.target_amount_cents, currency, intlLocale)} &bull; {pct}%
          </p>
          {!reached && (
            <p className="text-sm font-medium text-month-primary">
              {t("goalRemaining", { amount: formatCents(remainingCents, currency, intlLocale) })}
              {allowancesToGo !== null && (
                <span className="text-muted-foreground font-normal">
                  {" · "}
                  {t("goalAllowancesToGo", {
                    count: allowancesToGo,
                    days: allowancesToGo * allowanceIntervalDays,
                  })}
                </span>
              )}
            </p>
          )}
        </div>
        {/* Goals previously had no edit or delete anywhere in the app —
            a mistyped target or an abandoned goal was permanent. */}
        {(onEdit || onDelete || onMakePrimary) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                // 44 px: it was 24, too small for a child's finger.
                className="-my-2 -mr-2 inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={t("goalActionsAria", { name: goal.name })}
                data-testid="goal-menu"
              >
                <MoreVertical className="size-5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {onMakePrimary && !goal.is_primary && (
                <DropdownMenuItem onClick={onMakePrimary}>
                  <Star className="size-4 mr-2" />
                  {t("goalMakePrimary")}
                </DropdownMenuItem>
              )}
              {onEdit && (
                <DropdownMenuItem onClick={onEdit}>
                  <Pencil className="size-4 mr-2" />
                  {t("goalEdit")}
                </DropdownMenuItem>
              )}
              {onDelete && (
                <DropdownMenuItem
                  onClick={onDelete}
                  className="text-destructive focus:text-destructive"
                >
                  <Trash2 className="size-4 mr-2" />
                  {t("goalDelete")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <Progress
        value={pct}
        aria-label={t("goalProgressAria", { name: goal.name })}
        aria-describedby={`goal-${goal.id}-progress`}
      />
      {reached && requested && (
        <p className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-400/10 text-sm font-medium text-amber-700 dark:text-amber-200" data-testid="goal-requested">
          <Clock className="size-4 shrink-0" aria-hidden="true" />
          {t("goalRequested")}
        </p>
      )}
      {reached && !requested && (
        <button
          type="button"
          onClick={onReadyToBuy}
          disabled={asking}
          aria-busy={asking || undefined}
          className="min-h-11 w-full rounded-lg bg-month-primary px-3 text-sm font-semibold text-primary-foreground disabled:opacity-60"
          data-testid="goal-ready-to-buy"
        >
          {t("readyToBuy")}
        </button>
      )}
    </div>
  );
}
