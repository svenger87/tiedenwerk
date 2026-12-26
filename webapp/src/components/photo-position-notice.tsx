"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";

/**
 * What leaves the house because of a photo, said where photos come in: its
 * position goes to a map service for the place name (lib/photo-place.ts),
 * until "Photo information" is switched off.
 */
export function PhotoPositionNotice() {
  const t = useTranslations("settings.photos");
  return (
    <p className="text-xs text-muted-foreground" data-testid="photo-position-notice">
      {t.rich("positionNotice", {
        link: (chunks) => (
          <Link href="/settings/screensaver#photo-info" className="underline underline-offset-2">
            {chunks}
          </Link>
        ),
      })}
    </p>
  );
}
