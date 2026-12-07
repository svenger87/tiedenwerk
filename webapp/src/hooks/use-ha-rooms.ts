"use client";

import { useCallback, useMemo } from "react";
import { useHomeAssistantEntityStates, useHomeAssistantStatus } from "./use-home-assistant";
import { useRooms } from "./use-rooms-table";
import { useCatalogue } from "./use-catalogue";
import { useEntityAction } from "./use-entity-action";
import { allOffSwitchesOf, favouritesOf, hasEntity, scenesOf, type CatalogueEntityRow } from "@/lib/ha/room-rows";
import { isHaConnected, isHaTokenRejected } from "@/lib/ha-connection";
import { POLL_MS } from "@/lib/home-assistant-optimism";
import type { CatalogueItem } from "@/types/database";
import type { HAEntity } from "@/types/home-assistant";

/**
 * The room screen's rooms, devices, favourites, scenes and states, and the
 * runner every tap goes through — in one place, so the Home screen's device
 * menu reads exactly what the room screen reads and the two cannot disagree
 * about which room a lamp is in or whether it is on.
 *
 * Each call has its own `action` (`useEntityAction`): the optimistic guesses
 * and the §6 confirmation belong to the surface that raised them. The data
 * underneath is shared — the rooms, the catalogue and the family's one Home
 * Assistant poll (`["ha-states", familyId]`) are each one query, however many
 * surfaces call this.
 *
 * The parts a screen needs to tell its failures apart (the settings could not
 * be read, the rooms are still loading, Home Assistant refused the token) are
 * passed through as `queries`; `status` is the one-word summary for a surface
 * that only needs to know whether it can draw yet.
 */

const NO_STATES: HAEntity[] = [];

export type HaRoomsStatus = "loading" | "error" | "ready";

export function useHaRooms() {
  const settings = useHomeAssistantStatus();
  const rooms = useRooms();
  const catalogue = useCatalogue();

  /**
   * "Configured", not "answering": it is the only thing that tells "nobody
   * has set Home Assistant up" from "it is set up and currently down". False
   * as well when the settings query failed — see `queries.settings.isError`.
   */
  const isConnected = isHaConnected(settings.data);

  /**
   * Every entity we need a state for, deduped and stable.
   *
   * `entityIds` keys the poll's selector, so an array rebuilt every render
   * would select again every render. Catalogue rows without an `entity_id` are
   * excluded deliberately: the catalogue holds things that are not smart
   * devices, and asking Home Assistant about them would be asking about
   * nothing.
   */
  const entityIds = useMemo(
    () => Array.from(new Set(catalogue.data.filter(hasEntity).map((i) => i.entity_id))).sort(),
    [catalogue.data],
  );

  // A selector over the family's one shared poll (hooks/use-ha-states.ts).
  const states = useHomeAssistantEntityStates(entityIds, isConnected, POLL_MS);
  const entities = states.data ?? NO_STATES;

  const stateByEntity = useMemo(() => new Map(entities.map((e) => [e.entity_id, e])), [entities]);

  /**
   * Every tile's taps: the optimistic flip and its three exits, the §6
   * confirmation and the failure toast — `hooks/use-entity-action.ts`.
   * The caller renders `action.dialog` once.
   */
  const action = useEntityAction(stateByEntity);

  /**
   * Grouped by `room_id`, never by the legacy free-text `room` column.
   * `rooms` already arrives ordered by position then name, so iterating it
   * gives the household's own order for free — do not re-sort the rooms.
   *
   * Inside a room the rows go by `position`. Positions count within a room
   * (#855) and the API orders by them across the whole family, so the rooms
   * come interleaved; grouping first and then ordering each room keeps the
   * family's order whatever the cache holds. The sort is stable, so ties keep
   * the API's own order (name).
   *
   * A `room_id` pointing at a room that no longer exists (the FK is
   * `ON DELETE SET NULL`, so it shouldn't, but it is asserted rather than
   * assumed) falls into the same "no room" bucket as a null one instead of
   * vanishing from the screen.
   *
   * `rows` holds every row, a bike or a lawnmower included, as the room
   * screen draws them; `byRoom` and `unroomed` only the rows with a device
   * behind them, which is all a list of controls has use for.
   */
  const grouped = useMemo(() => {
    const rowsByRoom = new Map<string, CatalogueItem[]>();
    for (const room of rooms.data) rowsByRoom.set(room.id, []);
    const unroomedRows: CatalogueItem[] = [];
    for (const item of catalogue.data) {
      if (item.room_id && rowsByRoom.has(item.room_id)) rowsByRoom.get(item.room_id)!.push(item);
      else unroomedRows.push(item);
    }
    for (const list of rowsByRoom.values()) list.sort((a, b) => a.position - b.position);
    const byRoom = new Map<string, CatalogueEntityRow[]>();
    for (const [id, list] of rowsByRoom) byRoom.set(id, list.filter(hasEntity));
    return {
      rows: { byRoom: rowsByRoom, unroomed: unroomedRows },
      byRoom,
      unroomed: unroomedRows.filter(hasEntity),
    };
  }, [catalogue.data, rooms.data]);

  /**
   * Which room a device is in is unknown while the rooms query is in flight
   * or after it failed. Grouping anyway would file every roomed device under
   * "No room" — the wrong-while-loading bug the devices screen has already
   * paid for twice.
   */
  const roomsUnknown = rooms.isLoading || rooms.isError;

  /*
    The two rows above the rooms (components/home-assistant/room-shortcuts.tsx):
    the favourites in the family's order, and every scene and script, in the
    rooms' order once that is known. Both are shortcuts — each device stays in
    its room as well.
  */
  const favourites = useMemo(() => favouritesOf(catalogue.data), [catalogue.data]);
  const scenes = useMemo(
    () => scenesOf(catalogue.data, roomsUnknown ? [] : rooms.data),
    [catalogue.data, rooms.data, roomsUnknown],
  );
  /** The switches the family ticked into "All off" (Settings → Devices); no switch is in it otherwise. */
  const allOffSwitches = useMemo(() => allOffSwitchesOf(catalogue.data), [catalogue.data]);

  /*
    "loading" until the rooms, the catalogue and the first poll are in — until
    the poll answers every tile would say "Not reachable" about devices that
    are fine. With Home Assistant not connected, or nothing in the catalogue to
    ask about, there is no poll to wait for.

    "error" only when a source failed with nothing to show for it
    (`isLoadingError`). A background poll that fails over a reading we already
    have keeps the last reading on screen — "ready", with `statesError` for
    the surface to word it — rather than blanking a wall panel for one missed
    tick.
  */
  const awaitingStates = isConnected && entityIds.length > 0 && states.isPending;
  const status: HaRoomsStatus =
    settings.isLoadingError || rooms.isLoadingError || catalogue.isLoadingError || states.isLoadingError
      ? "error"
      : settings.isLoading || rooms.isLoading || catalogue.isLoading || awaitingStates
        ? "loading"
        : "ready";

  /** The poll's last attempt failed, cached reading or not. */
  const statesError = isConnected && states.isError;
  /** …because Home Assistant refused the saved token: only reconnecting in Settings fixes that. */
  const tokenRejected = statesError && isHaTokenRejected(states.error);

  const { refetch: refetchSettings } = settings;
  const { refetch: refetchRooms } = rooms;
  const { refetch: refetchCatalogue } = catalogue;
  const { refetch: refetchStates } = states;
  /** Asks everything again: the setting, the rooms, the catalogue and, when connected, the poll. */
  const refetch = useCallback(() => {
    void refetchSettings();
    void refetchRooms();
    void refetchCatalogue();
    if (isConnected) void refetchStates();
  }, [refetchSettings, refetchRooms, refetchCatalogue, refetchStates, isConnected]);

  return {
    status,
    isConnected,
    rooms: rooms.data,
    byRoom: grouped.byRoom,
    unroomed: grouped.unroomed,
    /** The same grouping over every row, plain things included: the room screen draws those too. */
    rows: grouped.rows,
    /** Every catalogue row, in the API's order. */
    catalogue: catalogue.data,
    roomsUnknown,
    favourites,
    scenes,
    allOffSwitches,
    stateByEntity,
    statesError,
    tokenRejected,
    action,
    refetch,
    /** The queries underneath, for a screen that words each failure on its own. */
    queries: { settings, rooms, catalogue, states },
  };
}

export type HaRooms = ReturnType<typeof useHaRooms>;
