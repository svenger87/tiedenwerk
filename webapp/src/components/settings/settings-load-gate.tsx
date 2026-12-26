"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ErrorState } from "@/components/error-state";
import { Skeleton } from "@/components/ui/skeleton";

/** What the gate needs of a useSetting query. */
export interface SettingRead {
  data: unknown;
  isError: boolean;
  fetchStatus: string;
  refetch: () => unknown;
}

/**
 * Controls that save a whole settings value, shown only once that value has
 * been read (lib/setting-read.ts). Until then a skeleton; when the read failed,
 * or waits for the network, what happened and a retry. A failed refetch keeps
 * the controls: the value read before is still there.
 */
export function SettingsLoadGate({ queries, children }: { queries: SettingRead[]; children: ReactNode }) {
  const t = useTranslations("common");
  const unread = queries.filter((q) => q.data === undefined);
  if (unread.length === 0) return children;
  if (unread.some((q) => q.isError || q.fetchStatus === "paused")) {
    return (
      <ErrorState
        title={t("settingsNotReadTitle")}
        message={t("settingsNotReadBody")}
        onRetry={() => unread.forEach((q) => void q.refetch())}
      />
    );
  }
  return (
    <div className="space-y-4" data-testid="settings-loading">
      <Skeleton className="h-32 w-full rounded-xl" />
      <Skeleton className="h-48 w-full rounded-xl" />
    </div>
  );
}
