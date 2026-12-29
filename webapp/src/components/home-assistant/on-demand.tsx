"use client";

import { onDemand } from "@/components/on-demand-part";
import { OnDemandModule } from "@/lib/on-demand";

/**
 * The number pad before something opens, fetched after the first load. Its
 * command has not gone out yet: a miss must not reload the page over it.
 */
export const openingPinDialog = new OnDemandModule(
  () => import("@/components/home-assistant/opening-pin-dialog").then((m) => m.OpeningPinDialog),
  { reloadWhenGone: false },
);

export const OpeningPinDialog = onDemand(openingPinDialog);

/** Only wanted on Home while Home Assistant does not answer, so not in its first load. */
export const HaLastReachedLater = onDemand(
  new OnDemandModule(() => import("@/components/home-assistant/ha-last-reached").then((m) => m.HaLastReached), { reloadWhenGone: false }),
);
