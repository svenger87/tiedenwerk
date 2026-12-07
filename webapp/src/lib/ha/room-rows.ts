/**
 * What goes in the two rows at the top of the room screen, and which switches
 * "All off" may touch — read from the catalogue alone, so the settings page
 * and the room screen cannot disagree about them.
 */
import type { CatalogueItem } from "@/types/database";

/** A catalogue row with an entity behind it. */
export type CatalogueEntityRow = CatalogueItem & { entity_id: string };

/** The row has a device behind it — not a bike or a lawnmower. */
export const hasEntity = (item: CatalogueItem): item is CatalogueEntityRow =>
  typeof item.entity_id === "string" && item.entity_id.length > 0;

const domainOf = (entityId: string) => entityId.split(".")[0];

/**
 * The family's favourites in the order it gave them; one without a place yet
 * goes last, and those among themselves by name.
 */
export function favouritesOf(items: readonly CatalogueItem[]): CatalogueItem[] {
  return items
    .filter((item) => item.favourite)
    .sort(
      (a, b) =>
        (a.favourite_position ?? Number.MAX_SAFE_INTEGER) - (b.favourite_position ?? Number.MAX_SAFE_INTEGER) ||
        a.name.localeCompare(b.name),
    );
}

/**
 * Every scene and script in the catalogue, in the order the room screen
 * draws the rooms (`rooms` as they come, then each room's own order), the
 * room-less ones last; each entity once, however many rows name it. They stay
 * in their rooms as well — the row is a shortcut, not a move.
 */
export function scenesOf(
  items: readonly CatalogueItem[],
  rooms: readonly { id: string }[],
): CatalogueEntityRow[] {
  const rank = new Map(rooms.map((room, i) => [room.id, i]));
  // A room-less row, or one whose room is gone, comes after every room.
  const roomRank = (item: CatalogueItem) => (item.room_id ? rank.get(item.room_id) : undefined) ?? rooms.length;
  const runnable = items
    .filter(hasEntity)
    .filter((item) => {
      const domain = domainOf(item.entity_id);
      return domain === "scene" || domain === "script";
    })
    .map((item, index) => ({ item, index }))
    .sort((a, b) => roomRank(a.item) - roomRank(b.item) || a.item.position - b.item.position || a.index - b.index);
  const seen = new Set<string>();
  const out: CatalogueEntityRow[] = [];
  for (const { item } of runnable) {
    if (seen.has(item.entity_id)) continue;
    seen.add(item.entity_id);
    out.push(item);
  }
  return out;
}

/** The switches the family ticked into "All off". The API refuses the tick on anything else. */
export function allOffSwitchesOf(items: readonly CatalogueItem[]): Set<string> {
  return new Set(
    items.filter(hasEntity).filter((item) => item.all_off && domainOf(item.entity_id) === "switch").map((i) => i.entity_id),
  );
}
