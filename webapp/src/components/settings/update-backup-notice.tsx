"use client";

import { AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";
import type { BackupFailure } from "@/lib/update-status";
import { useDateFnsLocale } from "@/hooks/use-intl-locale";
import { useTimeFormat } from "@/hooks/use-time-format";

/**
 * The top of Settings when an automatic update waits because the backup it
 * takes first did not work (tiedenwerk-self-update.sh, update_backup). Shown
 * until a backup gets through; there is nothing to dismiss, the fix is on
 * the server.
 */
export function UpdateBackupNotice({ failure }: { failure: BackupFailure | null | undefined }) {
  const t = useTranslations("settings.updateStatus");
  const dateLocale = useDateFnsLocale();
  const { formatDateTime } = useTimeFormat();
  if (!failure) return null;

  const at = new Date(failure.at);
  const noRoom = failure.kind === "space";
  // Needed rounded up, free rounded down, so the two never read as the same.
  const gb = (mb: number, round: (n: number) => number) => (round(mb / 102.4) / 10).toLocaleString(dateLocale.code);

  return (
    <div
      role="alert"
      data-testid="update-backup-notice"
      data-kind={failure.kind}
      className="mb-6 rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warning-strong" strokeWidth={1.75} aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="font-display text-base font-semibold">{noRoom ? t("backupSpaceTitle") : t("backupFailedTitle")}</p>
          <p className="text-sm text-muted-foreground">
            {noRoom && failure.needMb > 0
              ? t("backupSpaceBody", { need: gb(failure.needMb, Math.ceil), free: gb(failure.freeMb, Math.floor) })
              : t("backupFailedBody")}{" "}
            {failure.retries ? t("backupRetries") : t("backupNextUpdate")}
            {Number.isNaN(at.getTime()) ? "" : ` ${t("pullAt", { time: formatDateTime(at) })}`}
          </p>
          {failure.dir && <p className="break-words text-xs text-muted-foreground">{t("backupFolder", { folder: failure.dir })}</p>}
          {failure.logFile && <p className="text-xs text-muted-foreground">{t("detailsLog", { log: failure.logFile })}</p>}
        </div>
      </div>
    </div>
  );
}
