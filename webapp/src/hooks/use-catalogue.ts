"use client";

import { useKeepRemoteImages } from "./use-keep-remote-images";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useFamilyStore } from "@/stores/family-store";
import type { CatalogueItem } from "@/types/database";
import { invalidateHaStates } from "./use-ha-states";

const KEY = "catalogue";

/**
 * A stable empty array.
 *
 * `useQuery`'s `data` is undefined until it resolves, and a `= []` default in
 * a destructure is a fresh array every render — which turns any effect or
 * memo keyed on it into one that fires every render. That pegged a tab here
 * once.
 */
const EMPTY: CatalogueItem[] = [];

/**
 * Drop the row from the cache rather than trusting a refetch to return a list
 * without it. `invalidateQueries` is deduped against whatever fetch is already
 * in flight, and on a family board something usually is.
 */
function forget(qc: QueryClient, familyId: string | undefined, id: string) {
  qc.setQueryData<CatalogueItem[]>([KEY, familyId], (old) => old?.filter((x) => x.id !== id));
  void qc.invalidateQueries({ queryKey: [KEY, familyId] });
}

/**
 * Thrown by `useAddCatalogueItem` when the server rejected the add because
 * this entity/builtin key is already catalogued. Kept as its own class,
 * rather than a generic `Error`, so the screen can tell "you already have
 * that device" apart from any other failure.
 */
export class CatalogueDuplicateError extends Error {
  constructor() {
    super("catalogue add: duplicate entity");
    this.name = "CatalogueDuplicateError";
  }
}

/** `enabled: false` asks nothing (what is already cached is still read). */
export function useCatalogue({ enabled = true }: { enabled?: boolean } = {}) {
  const { family } = useFamilyStore();
  const query = useQuery({
    queryKey: [KEY, family?.id],
    enabled: Boolean(family?.id) && enabled,
    queryFn: async (): Promise<CatalogueItem[]> => {
      const r = await fetch(`/api/catalogue?family_id=${family!.id}`);
      if (!r.ok) throw new Error(`catalogue: ${r.status}`);
      return ((await r.json()) as { items: CatalogueItem[] }).items;
    },
  });
  // Old entries whose picture is still an address on the web are brought onto this server.
  useKeepRemoteImages("device", query.data, [KEY]);
  return { ...query, data: query.data ?? EMPTY };
}

export function useAddCatalogueItem() {
  const qc = useQueryClient();
  const { family } = useFamilyStore();
  return useMutation({
    mutationFn: async (body: {
      kind: CatalogueItem["kind"];
      entity_id?: string;
      builtin_key?: string;
      name: string;
      room?: string;
      room_id?: string | null;
      image_url?: string;
    }): Promise<CatalogueItem> => {
      const r = await fetch("/api/catalogue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ family_id: family!.id, ...body }),
      });
      if (!r.ok) {
        if (r.status === 409) throw new CatalogueDuplicateError();
        throw new Error(`catalogue add: ${r.status}`);
      }
      return ((await r.json()) as { item: CatalogueItem }).item;
    },
    onSuccess: () => {
      // A device's entity is new to the family's poll; ask it now.
      void invalidateHaStates(qc, family?.id);
      return qc.invalidateQueries({ queryKey: [KEY, family?.id] });
    },
  });
}

export function useUpdateCatalogueItem() {
  const qc = useQueryClient();
  const { family } = useFamilyStore();
  return useMutation({
    mutationFn: async ({
      id,
      ...patch
    }: {
      id: string;
      name?: string;
      room?: string;
      room_id?: string | null;
      image_url?: string;
      position?: number;
      /** On or off the favourites; the server puts a new favourite at the end. */
      favourite?: boolean;
      /** Switches only: the room's "All off" turns this one off too. */
      all_off?: boolean;
    }): Promise<CatalogueItem> => {
      const r = await fetch(`/api/catalogue/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ family_id: family!.id, ...patch }),
      });
      if (!r.ok) throw new Error(`catalogue update: ${r.status}`);
      return ((await r.json()) as { item: CatalogueItem }).item;
    },
    onSuccess: () => {
      // A device's entity is new to the family's poll; ask it now.
      void invalidateHaStates(qc, family?.id);
      return qc.invalidateQueries({ queryKey: [KEY, family?.id] });
    },
  });
}

export type CatalogueList = "devices" | "favourites";

/**
 * The cached list in the order `ids` gives: each named row's `position` (or
 * `favourite_position`) becomes its index, as the server will write it.
 * Rows not named keep theirs. Exported for the spec.
 */
export function reorderedCatalogue(
  items: CatalogueItem[],
  list: CatalogueList,
  ids: string[],
): CatalogueItem[] {
  const index = new Map(ids.map((id, i) => [id, i]));
  const field = list === "devices" ? "position" : "favourite_position";
  const next = items.map((item) => (index.has(item.id) ? { ...item, [field]: index.get(item.id)! } : item));
  // The cache is kept in the order GET returns: position, then name.
  return list === "devices"
    ? [...next].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
    : next;
}

/**
 * Put the family's devices, or its favourites, in a new order: one request,
 * rewritten whole on the server or not at all. The cache moves at once so a
 * dragged row stays where it was dropped, and goes back if the server says no.
 */
export function useReorderCatalogue() {
  const qc = useQueryClient();
  const { family } = useFamilyStore();
  const key = [KEY, family?.id];
  return useMutation({
    mutationFn: async ({ list, ids }: { list: CatalogueList; ids: string[] }): Promise<{ updated: number }> => {
      const r = await fetch("/api/catalogue/reorder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ family_id: family!.id, list, ids }),
      });
      if (!r.ok) throw new Error(`catalogue reorder: ${r.status}`);
      return r.json();
    },
    onMutate: async ({ list, ids }) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<CatalogueItem[]>(key);
      if (previous) qc.setQueryData<CatalogueItem[]>(key, reorderedCatalogue(previous, list, ids));
      return { previous };
    },
    onError: (_error, _vars, context) => {
      if (context?.previous) qc.setQueryData(key, context.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
}

export interface ProposedRoom {
  areaId: string;
  name: string;
  existingRoomId?: string;
  assign: Array<{ catalogueItemId: string; title: string }>;
}

export interface RoomImportProposal {
  rooms: ProposedRoom[];
  unassignedAreas: number;
}

export interface RoomImportChoice {
  areaId: string;
  name: string;
  include: boolean;
  assign: string[];
}

/** The server's reason, kept so the dialog can say which kind of failure it was. */
export class RoomImportError extends Error {
  constructor(public reason: string) {
    super(`catalogue import-rooms: ${reason}`);
  }
}

/**
 * What importing Home Assistant's areas would do (RFC-006 §3.3). Read only,
 * fetched when the dialog opens and never cached: it is a one-off, and what it
 * proposes goes stale as soon as a room is set by hand.
 */
export function useRoomImportProposal(enabled: boolean) {
  const { family } = useFamilyStore();
  return useQuery({
    queryKey: [KEY, family?.id, "import-rooms"],
    enabled: enabled && !!family?.id,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    // Not again on focus: a fresh proposal under the open dialog would reset
    // nothing the household typed (the dialog keeps edits by area), but it
    // would move the list while they read it.
    refetchOnWindowFocus: false,
    queryFn: async (): Promise<RoomImportProposal> => {
      const r = await fetch(`/api/catalogue/import-rooms?family_id=${family!.id}`);
      if (!r.ok) {
        const body = (await r.json().catch(() => ({}))) as { error?: string };
        throw new RoomImportError(body.error ?? String(r.status));
      }
      return r.json();
    },
  });
}

/** Applies what the household confirmed; nothing else writes rooms from Home Assistant. */
export function useImportCatalogueRooms() {
  const qc = useQueryClient();
  const { family } = useFamilyStore();
  return useMutation({
    /** `skipped`: listed devices that had a room by the time Import was pressed (or are not the family's). */
    mutationFn: async (rooms: RoomImportChoice[]): Promise<{ createdRooms: number; assigned: number; skipped: number }> => {
      const r = await fetch("/api/catalogue/import-rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ family_id: family!.id, rooms }),
      });
      if (!r.ok) throw new RoomImportError(String(r.status));
      return r.json();
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [KEY, family?.id] });
      void qc.invalidateQueries({ queryKey: ["rooms", family?.id] });
    },
  });
}

export function useDeleteCatalogueItem() {
  const qc = useQueryClient();
  const { family } = useFamilyStore();
  return useMutation({
    mutationFn: async (id: string): Promise<void> => {
      const r = await fetch(`/api/catalogue/${id}?family_id=${family!.id}`, {
        method: "DELETE",
      });
      if (!r.ok) throw new Error(`catalogue delete: ${r.status}`);
    },
    onSuccess: (_data, id) => forget(qc, family?.id, id),
  });
}
