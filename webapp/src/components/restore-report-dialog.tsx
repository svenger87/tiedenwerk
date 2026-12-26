"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useHydrated } from "@/hooks/use-browser-value";
import { useRestoreReport } from "@/stores/restore-report";

/** What a restore left out, one line per kind; stays until it is closed by hand. */
export function RestoreReportDialog() {
  const t = useTranslations("join.restoreReport");
  const nav = useTranslations("nav");
  const hydrated = useHydrated();
  const { lines, dismiss } = useRestoreReport();
  if (!hydrated || lines.length === 0) return null;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) dismiss(); }}>
      <DialogContent data-testid="restore-report" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("body")}</DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-2 pl-5 text-sm">
          {lines.map((line) => (
            <li key={line.kind === "rows" ? `rows-${line.area}` : line.kind}>
              {line.kind === "rows"
                ? t("rows", { count: line.count, area: line.area === "other" ? t("other") : nav(line.area) })
                : t(line.kind, { count: line.count })}
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button onClick={dismiss}>{t("done")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
