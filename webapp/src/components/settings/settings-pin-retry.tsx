"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PinDigits, type PinDigitsHandle } from "@/components/settings/pin-digits";
import { grantUnlock } from "@/lib/pin-session";
import { readPinCheck, type PinCheck } from "@/lib/sign-in-failures";
import { useFamilyStore } from "@/stores/family-store";
import { useQuery } from "@tanstack/react-query";

/** The server refused for want of the settings PIN (a 403 `pin_required`, thrown as this message by the hooks). */
export function isPinRequiredError(err: unknown): boolean {
  return err instanceof Error && err.message === "pin_required";
}

/** The person was asked for the PIN and cancelled: nothing was saved. */
export class PinNotEnteredError extends Error {
  constructor() {
    super("pin_not_entered");
    this.name = "PinNotEnteredError";
  }
}

/**
 * A settings change the server refuses for want of the settings PIN, asked
 * for in place and then made: the same request once more.
 *
 * The usual answer to a `pin_required` is `relockSettings()`, which puts
 * PinGuard's PIN screen back up in place of the page. That is right when
 * nothing is being edited, and wrong on a form: the page unmounts and takes
 * whatever was typed with it. Here the PIN is asked in a dialog over the
 * page, the server unlock is recorded by `/api/pin`'s verify like PinGuard's,
 * and the change goes through without being typed again. Cancel leaves the
 * form as it was; the caller says it was not saved.
 *
 * `withSettingsPin(action)` runs `action`; on `pin_required` it asks, and
 * after a right PIN runs `action` once more, whose answer (or error) is the
 * result. Cancelled: it rejects with `PinNotEnteredError`. Render `pinPrompt`.
 */
export function useSettingsPinRetry(): {
  withSettingsPin: <T>(action: () => Promise<T>) => Promise<T>;
  pinPrompt: ReactNode;
} {
  const [open, setOpen] = useState(false);
  // Each prompt is a fresh dialog (its key): no error or check left over from the last one.
  const [prompt, setPrompt] = useState(0);
  const answer = useRef<((entered: boolean) => void) | null>(null);

  const settle = useCallback((entered: boolean) => {
    const resolve = answer.current;
    answer.current = null;
    setOpen(false);
    resolve?.(entered);
  }, []);

  const withSettingsPin = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    try {
      return await action();
    } catch (err) {
      if (!isPinRequiredError(err)) throw err;
    }
    // One prompt at a time: a second refusal while one is up answers the first "no".
    answer.current?.(false);
    const entered = await new Promise<boolean>((resolve) => {
      answer.current = resolve;
      setPrompt((n) => n + 1);
      setOpen(true);
    });
    if (!entered) throw new PinNotEnteredError();
    return action();
  }, []);

  const pinPrompt = (
    <SettingsPinDialog key={prompt} open={open} onUnlocked={() => settle(true)} onCancel={() => settle(false)} />
  );
  return { withSettingsPin, pinPrompt };
}

/**
 * The settings PIN asked BEFORE an action, every time: `askPin()` resolves
 * true after a right PIN (the server unlock recorded by `/api/pin`'s verify,
 * as everywhere), false when cancelled. For a parent's decision outside
 * Settings -- Yes / No on the Rewards page -- where the screen is a shared
 * wall panel: an unlock left over from a parent's Settings visit minutes ago
 * must not let a child's tap through without the PIN being typed. The route
 * checks the server unlock all the same; this is the screen's half.
 *
 * A family with no PIN at all has nothing to ask (the routes are open to it,
 * as Settings is): `askPin()` resolves true at once. While that is not known
 * yet, or could not be read, it asks -- the verify then says what is wrong.
 * `askPin({ force: true })` asks even then: the route answered pin_required,
 * so a PIN was set since the status was read.
 *
 * A PIN typed here opens one decision, not Settings: the verify is sent with
 * scope "decision", so the browser's settings unlock (grantUnlock) is not
 * written and the server records a one-minute unlock instead of Settings'
 * fifteen (an unlock the device already had is never shortened). Otherwise a
 * parent's Yes on the wall's Rewards page would leave Settings open to the
 * next tap on "Verwalten".
 */
export function useSettingsPinPrompt(description?: string): {
  askPin: (options?: { force?: boolean }) => Promise<boolean>;
  pinPrompt: ReactNode;
} {
  const familyId = useFamilyStore((s) => s.family?.id);
  const { data: status } = useQuery({
    queryKey: ["pin-status", familyId],
    queryFn: async (): Promise<{ set: boolean }> => {
      const res = await fetch(`/api/pin?family_id=${familyId}`);
      if (!res.ok) throw new Error("Failed to load PIN status");
      return res.json();
    },
    enabled: !!familyId,
  });
  const noPin = status?.set === false;
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState(0);
  const answer = useRef<((entered: boolean) => void) | null>(null);

  const settle = useCallback((entered: boolean) => {
    const resolve = answer.current;
    answer.current = null;
    setOpen(false);
    resolve?.(entered);
  }, []);

  const askPin = useCallback(async (options?: { force?: boolean }): Promise<boolean> => {
    if (noPin && !options?.force) return true;
    answer.current?.(false);
    return new Promise<boolean>((resolve) => {
      answer.current = resolve;
      setPrompt((n) => n + 1);
      setOpen(true);
    });
  }, [noPin]);

  const pinPrompt = (
    <SettingsPinDialog key={prompt} open={open} scope="decision" description={description} onUnlocked={() => settle(true)} onCancel={() => settle(false)} />
  );
  return { askPin, pinPrompt };
}

function SettingsPinDialog({
  open,
  scope = "settings",
  description,
  onUnlocked,
  onCancel,
}: {
  open: boolean;
  /**
   * "settings" (the default) unlocks Settings, in the browser and on the
   * server, as PinGuard does. "decision" opens only the action it was asked
   * for: no browser unlock, a short server one (useSettingsPinPrompt).
   */
  scope?: "settings" | "decision";
  /** What the PIN is for; the settings change's own wording when left out. */
  description?: string;
  onUnlocked: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("components.pin");
  const familyId = useFamilyStore((s) => s.family?.id);
  const digits = useRef<PinDigitsHandle>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<Exclude<PinCheck, "valid"> | null>(null);
  // Whether this prompt is still the one asking. A check that answers after
  // Cancel (or after the next prompt replaced this one) neither unlocks nor
  // settles anything.
  const asking = useRef(open);
  useEffect(() => {
    asking.current = open;
    return () => {
      asking.current = false;
    };
  }, [open]);

  const cancel = () => {
    asking.current = false;
    onCancel();
  };

  const check = async (pin: string) => {
    if (checking) return;
    if (!familyId) {
      // No family on this screen to check the PIN for: say so, rather than nothing.
      setError("unavailable");
      digits.current?.reset();
      return;
    }
    setChecking(true);
    setError(null);
    let outcome: PinCheck;
    try {
      const res = await fetch("/api/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ family_id: familyId, action: "verify", pin, ...(scope === "decision" ? { scope } : {}) }),
      });
      outcome = await readPinCheck(res);
    } catch {
      outcome = "unavailable";
    }
    if (!asking.current) return;
    setChecking(false);
    if (outcome === "valid") {
      if (scope === "settings") grantUnlock(familyId);
      onUnlocked();
      return;
    }
    setError(outcome);
    digits.current?.reset();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) cancel();
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{description ?? t("retryDescription")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col items-center gap-3 py-2">
          <PinDigits
            ref={digits}
            onComplete={check}
            disabled={checking}
            idPrefix="settings-pin-retry"
            digitLabel={(position) => t("digitAria", { position })}
          />
          <p className="min-h-5 text-sm text-destructive" role="status">
            {checking ? (
              <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden="true" />
            ) : error === "rateLimited" ? (
              t("pinRateLimited")
            ) : error === "unavailable" ? (
              t("pinUnavailable")
            ) : error === "wrong" ? (
              t("incorrect")
            ) : null}
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={cancel}>
            {t("cancel")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
