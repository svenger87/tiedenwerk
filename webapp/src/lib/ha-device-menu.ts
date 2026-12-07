/**
 * What the Home screen's device menu (components/floating-lights-fab.tsx)
 * shows. It is a quick panel, not the room screen: lights, switches and two
 * kinds of reading. A room holding only other things — a lock, a media player,
 * a scene — has nothing in it for the menu, and is not shown there at all
 * rather than as a heading with nothing under it.
 */
export const MENU_DOMAINS: ReadonlySet<string> = new Set([
  "light",
  "switch",
  "input_boolean",
  "sensor",
  "binary_sensor",
]);

export function showsInMenu(entityId: string | null | undefined): entityId is string {
  if (!entityId) return false;
  return MENU_DOMAINS.has(entityId.split(".")[0]);
}

/** The rooms the menu's "All" tab lists: those with something in them it shows. */
export function roomsWithMenuItems<R extends { id: string }>(
  rooms: readonly R[],
  itemsByRoomId: ReadonlyMap<string, readonly { entity_id?: string | null }[]>,
): R[] {
  return rooms.filter((room) => (itemsByRoomId.get(room.id) ?? []).some((item) => showsInMenu(item.entity_id)));
}
