import type { SurfacePlugin } from "./types";
import { vehiclesPlugin } from "./vehicles";
import { energyPlugin } from "./energy";
import { camerasPlugin } from "./cameras";
import { stonksPlugin } from "./stonks";
import { pocketMoneyPlugin } from "./pocket-money";
import { photosPlugin } from "./photos";
import { mediaPlugin } from "./media";
import { gamesPlugin } from "./games";
import { videosPlugin } from "./videos";
import { notesPlugin } from "./notes";

/**
 * The registered surface plugins. Order here is the order plugins appear on
 * /settings/plugins; the nav and the settings menu have orders of their own.
 *
 * Listing a plugin here makes it exist, but does not put it on screen: its
 * nav entry, copy, settings entry and widget are lists of their own.
 * docs/wiki/Plugin-Development.md names them all.
 */
export const PLUGINS: readonly SurfacePlugin[] = [
  vehiclesPlugin,
  energyPlugin,
  camerasPlugin,
  stonksPlugin,
  pocketMoneyPlugin,
  photosPlugin,
  mediaPlugin,
  gamesPlugin,
  videosPlugin,
  notesPlugin,
];

/** Look up by id; returns undefined if not registered. */
export function getPlugin(id: string): SurfacePlugin | undefined {
  return PLUGINS.find((p) => p.id === id);
}
