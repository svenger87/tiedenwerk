"use client";

import { useSetting, useUpdateSetting } from "@/hooks/use-queries";
import { SETTINGS_KEYS } from "@/lib/settings-keys";
import { parseHiddenGames } from "./visibility";
import type { GameId } from "./catalog";

/**
 * The games this family switched off (Settings → Games). `ready` is false
 * until the saved choice has loaded; a failed load counts as ready with
 * nothing hidden, so a network error never takes the shelf away.
 */
export function useHiddenGames(options: { enabled?: boolean } = {}): { hidden: GameId[]; ready: boolean } {
  const { data, isPending, isError } = useSetting<unknown>(SETTINGS_KEYS.hiddenGames, [], options);
  return { hidden: parseHiddenGames(data), ready: !isPending || isError };
}

export function useUpdateHiddenGames() {
  return useUpdateSetting<GameId[]>();
}
