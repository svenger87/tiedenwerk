"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { ArrowUpRight, Share2, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { useBrowserValue } from "@/hooks/use-browser-value";
import { copyText } from "@/lib/clipboard";
import { projectLinks } from "@/lib/project-links";
import { useFamilyStore } from "@/stores/family-store";

const Demo = createContext(false);

// Only a boolean crosses the server boundary. Home needs no extra request,
// and the demo family code is not put into the page or a shared URL.
export function PublicDemoProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return <Demo.Provider value={enabled}>{children}</Demo.Provider>;
}

export function usePublicDemo() {
  return useContext(Demo);
}

// Only this household is replaced by docker/seed-demo.sql. Visitors can
// also create independent households on a public demo server.
export function useSharedDemoHousehold() {
  const familyId = useFamilyStore((state) => state.family?.id);
  return usePublicDemo() && familyId === "00000000-0000-0000-0000-000000000001";
}

export function DemoHomeActions() {
  const enabled = usePublicDemo();
  return enabled ? <DemoNotice /> : null;
}

const DISMISSED = "tiedenwerk:demo-notice-dismissed";

function readDismissed() {
  try {
    return sessionStorage.getItem(DISMISSED) === "1";
  } catch {
    return false;
  }
}

function DemoNotice() {
  const t = useTranslations("join");
  const common = useTranslations("common");
  const { site, install } = projectLinks(useLocale());
  const dismissed = useBrowserValue(readDismissed, null);
  const [closed, setClosed] = useState(false);
  const [manual, setManual] = useState(false);

  if (closed || dismissed !== false) return null;

  async function share() {
    if (navigator.share) {
      try {
        await navigator.share({ title: "Tiedenwerk", url: site });
        return;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
      }
    }
    const copied = await copyText(site);
    setManual(!copied);
    if (copied) toast.success(t("demoCopied"));
  }

  return (
    <aside
      aria-label={t("demoBannerTitle")}
      className="relative mx-auto mb-4 w-full max-w-3xl rounded-2xl border border-primary/25 bg-card px-3 py-2 text-sm sm:mb-6 sm:pr-14"
    >
      <div className="flex flex-col items-center justify-between gap-1 sm:flex-row sm:gap-3">
        <p className="w-full py-1 pr-9 text-muted-foreground sm:w-auto sm:pr-0">
          <strong className="mr-2 font-semibold text-foreground">{t("demoBannerTitle")}</strong>
          {t("demoOnlyExamples")}
        </p>
        <div className="flex w-full shrink-0 flex-wrap items-center justify-center gap-1 sm:w-auto">
          <button type="button" onClick={share} className="inline-flex min-h-11 items-center gap-2 rounded-xl px-3 font-medium hover:bg-accent">
            <Share2 className="size-4" aria-hidden />{t("demoShare")}
          </button>
          <a
            href={install}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center justify-center gap-1 rounded-xl bg-primary px-3 text-center font-medium text-primary-foreground hover:bg-primary/90"
          >
            {t("demoHost")} <ArrowUpRight className="size-4 shrink-0" aria-hidden />
          </a>
        </div>
      </div>
      <button
        type="button"
        aria-label={common("close")}
        className="absolute right-1 top-1 inline-flex size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-accent sm:top-2"
        onClick={() => {
          setClosed(true);
          try { sessionStorage.setItem(DISMISSED, "1"); } catch { /* Still closed in this view. */ }
        }}
      >
        <X className="size-4" aria-hidden />
      </button>
      {manual && (
        <label className="block border-t py-2" role="status">
          {common("copyFailed")}
          <input readOnly value={site} onFocus={(event) => event.target.select()} className="mt-1 h-11 w-full rounded-lg border bg-background px-2" />
        </label>
      )}
    </aside>
  );
}
