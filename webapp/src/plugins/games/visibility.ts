import { GAMES, type GameId } from "./catalog";

/**
 * Which games the family keeps on the shelf (discussion #282: "only the
 * puzzle"). Stored per family as the list of games switched *off*, so a game
 * added to the catalog later appears for everyone instead of starting hidden,
 * and the absent setting means "all of them".
 */

const GAME_IDS: ReadonlySet<string> = new Set(GAMES.map((g) => g.id));

export function isGameId(value: unknown): value is GameId {
  return typeof value === "string" && GAME_IDS.has(value);
}

/**
 * The stored value as it applies today: anything that is not an array of
 * known game ids reads as nothing hidden. A game removed from the catalog
 * drops out of the list rather than counting against the shelf.
 */
export function parseHiddenGames(value: unknown): GameId[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(isGameId))];
}

/** What the server accepts: an array of known, distinct game ids. */
export function isHiddenGamesValue(value: unknown): value is GameId[] {
  return (
    Array.isArray(value) &&
    value.every(isGameId) &&
    new Set(value).size === value.length
  );
}

/** The shelf in catalog order, without the hidden games. */
export function shownGames(hidden: readonly string[]): (typeof GAMES)[number][] {
  return GAMES.filter((g) => !hidden.includes(g.id));
}

/** The hidden list after `id`'s switch is set to `shown`, in catalog order. */
export function withGameShown(hidden: readonly string[], id: GameId, shown: boolean): GameId[] {
  const next = new Set(parseHiddenGames(hidden));
  if (shown) next.delete(id);
  else next.add(id);
  return GAMES.map((g) => g.id).filter((gid) => next.has(gid));
}
