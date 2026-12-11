"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { MoneyInput } from "@/components/pocket-money/money-input";
import { BOTTOM_SHEET } from "@/components/ui/sheet-placement";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { currencySymbol, parseMoneyInput } from "@/lib/pocket-money/amount-input";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Dialog heading, e.g. "Deposit", "Withdraw", "Spend". */
  title: string;
  /** One-line context under the heading. */
  description?: string;
  /** Label above the amount input. Defaults to a generic "Amount". */
  amountLabel?: string;
  /** When true, shows a second freeform "Reason" field (the kid's spend request, a parent's "Wofür?"). */
  withReason?: boolean;
  /** Label above the reason input, when shown. */
  reasonLabel?: string;
  /** Placeholder of the reason input ("Geburtstag Oma"). */
  reasonPlaceholder?: string;
  /**
   * The balance, for the hint "So viel hast du gerade nicht" when the amount
   * is more: said, not refused -- a request can still be sent, and the
   * parent's decision is where it is settled.
   */
  overBalanceCents?: number;
  /** Text on the confirm button. */
  confirmLabel: string;
  /** Currency code shown next to the amount field. Informational only. */
  currency?: string;
  /** Called with positive integer cents (+ optional reason text). */
  onConfirm: (cents: number, reason?: string) => void | Promise<void>;
  /** Disables the confirm button while a parent mutation is in flight. */
  isSubmitting?: boolean;
}

/**
 * Shared amount-entry modal used by:
 *   - `/settings/pocket-money` deposit + withdrawal (parent)
 *   - `/pocket-money` spend request (kid)
 *
 * Replaces three separate `window.prompt()` calls that were ugly,
 * un-styleable, and didn't support a Reason field (kid flow had to
 * fire two prompts back-to-back). Numeric input, validated to > 0,
 * confirm disabled until valid.
 */
/**
 * Turn what the mutation threw into something a person can act on.
 *
 * The server answers with short codes rather than sentences, so the two
 * that a family will actually hit get proper text; anything else falls
 * back to a generic line rather than showing a raw code.
 */
function messageFor(err: unknown, t: (key: string) => string): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes("insufficient_funds")) return t("errorInsufficientFunds");
  if (raw.includes("already_decided")) return t("errorAlreadyDecided");
  return t("errorGeneric");
}

export function AmountDialog({
  open,
  onOpenChange,
  title,
  description,
  amountLabel,
  withReason = false,
  reasonLabel,
  reasonPlaceholder,
  overBalanceCents,
  confirmLabel,
  currency = "EUR",
  onConfirm,
  isSubmitting = false,
}: Props) {
  const t = useTranslations("pocketMoney");
  const intlLocale = useIntlLocale();
  const [amount, setAmount] = useState<string>("");
  // One send at a time: a second Enter or tap while the first is on its way does nothing.
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState<string>("");
  const [error, setError] = useState<string | null>(null);

  // Reset state every time the dialog opens so a previous attempt's
  // value doesn't leak into the next interaction. Done during render, so the
  // opening frame is already blank.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setAmount("");
      setReason("");
      setError(null);
    }
  }

  const parsed = parseMoneyInput(amount, { locale: intlLocale });
  const valid = parsed.ok;
  const cents = parsed.ok ? parsed.cents : 0;
  const over = overBalanceCents !== undefined && parsed.ok && parsed.cents > overBalanceCents;

  const handleSubmit = async () => {
    if (!parsed.ok || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(cents, withReason ? reason.trim() : undefined);
      onOpenChange(false);
    } catch (err) {
      // Without this the rejection escaped, `onOpenChange(false)` never
      // ran, and nothing was rendered: the dialog simply sat there. The
      // most likely trigger is routine — withdrawing more than the
      // balance returns 400 insufficient_funds — so the commonest error
      // in the feature was also the most invisible.
      setError(messageFor(err, t));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={`sm:max-w-sm ${BOTTOM_SHEET}`}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>

        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="amount-dialog-amount">
              {amountLabel ?? t("amountLabel")} ({currencySymbol(currency, intlLocale)})
            </Label>
            <MoneyInput
              id="amount-dialog-amount"
              autoFocus
              value={amount}
              onChange={setAmount}
              currency={currency}
              onEnter={() => {
                if (!withReason) void handleSubmit();
              }}
              describedBy={over ? "amount-dialog-over" : undefined}
              testId="amount-input"
            />
            {over && (
              <p id="amount-dialog-over" className="text-sm text-amber-700 dark:text-amber-300" data-testid="amount-over-balance">
                {t("spendOverBalance")}
              </p>
            )}
          </div>

          {withReason && (
            <div className="space-y-1">
              <Label htmlFor="amount-dialog-reason">
                {reasonLabel ?? t("reasonLabel")}
              </Label>
              <Input
                id="amount-dialog-reason"
                value={reason}
                maxLength={200}
                onChange={(e) => setReason(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && valid) void handleSubmit();
                }}
                placeholder={reasonPlaceholder ?? ""}
                data-testid="amount-reason"
              />
            </div>
          )}
        </div>

        {error && (
          <p role="alert" className="text-sm text-destructive px-1">
            {error}
          </p>
        )}

        <DialogFooter>
          <Button variant="ghost" className="min-h-11" onClick={() => onOpenChange(false)}>
            {t("cancel")}
          </Button>
          <Button className="min-h-11" onClick={() => void handleSubmit()} disabled={!valid || isSubmitting || busy} data-testid="amount-confirm">
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
