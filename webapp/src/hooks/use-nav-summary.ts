"use client";

import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { navSummaryKey, type NavSummary } from "@/lib/nav-summary";
import { feedIsCurrent } from "@/lib/realtime/feed-state";
import { useFamilyStore } from "@/stores/family-store";
import { useLiveBackstop } from "./use-live-backstop";

/** What the navigation shows of the family's data (lib/nav-summary.ts), kept fresh by the change feed (hooks/use-realtime.ts). */
export function useNavSummary() {
  const familyId = useFamilyStore((s) => s.family?.id);
  const backstop = useLiveBackstop(60_000, 5 * 60_000);
  return useQuery({
    queryKey: navSummaryKey(familyId),
    enabled: Boolean(familyId),
    refetchInterval: backstop,
    queryFn: async (): Promise<NavSummary> => {
      const r = await fetch("/api/nav-summary");
      if (!r.ok) throw new Error(`nav-summary: ${r.status}`);
      return (await r.json()) as NavSummary;
    },
  });
}

/**
 * Something saved on this screen while no change arrives by itself: the
 * numbers in the navigation are read again. With the feed running it
 * announces this screen's own changes too. Mounted once (app/providers.tsx).
 */
export function useNavSummaryAfterSaves() {
  const queryClient = useQueryClient();
  const familyId = useFamilyStore((s) => s.family?.id);
  useEffect(() => {
    if (!familyId) return;
    return queryClient.getMutationCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success" || feedIsCurrent()) return;
      void queryClient.invalidateQueries({ queryKey: navSummaryKey(familyId) });
    });
  }, [queryClient, familyId]);
}

type Counted = "tickers" | "vehicles" | "mediaPlayers" | "pocketMoneyAccounts";

/** For a plugin's `useOwnDataCount`. One that could not be read counts as still loading: the entry is not taken away for it. */
function useCount(what: Counted): { count: number | undefined; loading: boolean } {
  const { data, isPending } = useNavSummary();
  const count = data?.[what];
  return { count: count ?? undefined, loading: isPending || count === null };
}

export const useTickersCount = () => useCount("tickers");
export const useVehiclesCount = () => useCount("vehicles");
export const useMediaPlayersCount = () => useCount("mediaPlayers");
export const usePocketMoneyAccountsCount = () => useCount("pocketMoneyAccounts");
