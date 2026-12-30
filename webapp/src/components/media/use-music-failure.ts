"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { mediaFailure } from "@/hooks/use-media-player-state";

/** Why it did not work, in a sentence. */
export function useMusicFailure() {
  const t = useTranslations("media");
  return useCallback(
    (error: unknown) => {
      switch (mediaFailure(error)) {
        case "not_allowed":
          return t("favoriteNotAllowed");
        case "song_unknown":
          return t("songUnknown");
        case "not_found":
          return t("gone");
        default:
          return t("commandFailed");
      }
    },
    [t],
  );
}
