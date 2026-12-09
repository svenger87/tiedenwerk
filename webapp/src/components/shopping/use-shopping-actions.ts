"use client";

import { useCallback } from "react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/db/client";
import { useFamilyStore } from "@/stores/family-store";
import { showUndoToast } from "@/lib/undo-toast";
import { queryKeys } from "@/hooks/use-queries";
import type { useOfflineShopping, OfflineShoppingItem } from "@/hooks/use-offline-shopping";
import type { CatalogSearchResult } from "@/hooks/use-item-catalog";
import type { ScannedItem } from "@/components/shopping/barcode-scanner-dialog";
import { detectCategory } from "@/lib/shopping-categories";
import { itemFromInput, renameUnlinks, restoredRowForUndo, UNLINKED } from "@/lib/shopping-list";
import { bringSpecification } from "@/lib/bring-spec";
import { useBringSettings } from "@/hooks/use-bring";

type Shopping = ReturnType<typeof useOfflineShopping>;

export interface ShoppingMessages {
  addFailed: string;
  toggleFailed: string;
  deleteFailed: string;
  updateFailed: string;
  itemDeleted: string;
  cleared: (count: number) => string;
  clearedPartial: (deleted: number, total: number) => string;
  undo: string;
  undoFailed: string;
}

export type ItemPatch = Partial<Pick<OfflineShoppingItem, "name" | "quantity" | "unit" | "category" | "notes" | "image_url">>;

/** A catalogue entry with a picture whose name matches what was typed. */
function catalogMatch(name: string, results: readonly CatalogSearchResult[]) {
  const wanted = name.toLowerCase().trim();
  return results.find((result) => {
    if (!result.thumbnail_url && !result.image_url) return false;
    const candidate = result.name.toLowerCase().trim();
    return candidate === wanted || wanted.includes(candidate) || candidate.includes(wanted);
  });
}

/**
 * Everything both shopping pages do to the list — add, tick, edit, delete,
 * clear the ticked ones, and undo — in one place, so /shopping and
 * /einkaufen cannot drift apart again. `changed` is called after each change
 * that went through (the pages pass their Bring! link's `changed`).
 */
export function useShoppingActions({
  shopping,
  messages,
  changed,
  done,
}: {
  shopping: Shopping;
  messages: ShoppingMessages;
  /** After every change that reached the list. */
  changed: () => void;
  /** A little feedback once a change went through (the shop app vibrates). */
  done?: () => void;
}) {
  const { items, isOnline, createItem, updateItem, deleteItem } = shopping;
  const queryClient = useQueryClient();
  // Two-way sync unless switched off, as the server reads it (bring-sync.ts).
  const { data: bringSettings } = useBringSettings();
  const twoWay = bringSettings?.twoWaySync !== false;
  const { family } = useFamilyStore();

  const after = useCallback(() => {
    changed();
    done?.();
  }, [changed, done]);

  /** One typed line, read from the line alone (see itemFromInput). */
  const addText = async (text: string, catalog: readonly CatalogSearchResult[] = []): Promise<boolean> => {
    const parsed = itemFromInput(text);
    if (!parsed) return false;
    const match = catalogMatch(parsed.name, catalog);
    try {
      await createItem.mutateAsync({
        ...parsed,
        image_url: match ? match.thumbnail_url || match.image_url || null : null,
        catalog_item_id: match?.id ?? null,
      });
      after();
      return true;
    } catch {
      toast.error(messages.addFailed);
      return false;
    }
  };

  /**
   * A catalogue suggestion picked from the list under the field. `typed` is
   * what was in the field: an amount or a note typed with the name
   * ("2 Milch fettarm") goes with the picked item.
   */
  const addSuggestion = async (suggestion: CatalogSearchResult, typed = ""): Promise<boolean> => {
    const name = suggestion.name.trim();
    if (!name) return false;
    const extra = itemFromInput(typed);
    try {
      await createItem.mutateAsync({
        name,
        category: suggestion.category || detectCategory(name),
        quantity: extra?.quantity ?? null,
        unit: extra?.unit ?? null,
        notes: extra?.notes ?? null,
        image_url: suggestion.thumbnail_url || suggestion.image_url || null,
        catalog_item_id: suggestion.id,
      });
      after();
      return true;
    } catch {
      toast.error(messages.addFailed);
      return false;
    }
  };

  /** What the barcode scanner found. Throws on failure so the scanner keeps the product up. */
  const addScanned = async (item: ScannedItem) => {
    try {
      await createItem.mutateAsync({
        name: item.name,
        category: item.category,
        quantity: null,
        unit: null,
        notes: item.notes,
        image_url: item.image_url,
        catalog_item_id: item.catalog_item_id,
      });
    } catch (err) {
      toast.error(messages.addFailed);
      throw err;
    }
    after();
  };

  const toggle = async (item: OfflineShoppingItem) => {
    try {
      await updateItem.mutateAsync({ id: item.id, checked: !item.checked });
      after();
    } catch {
      toast.error(messages.toggleFailed);
    }
  };

  /**
   * The item sheet's changes. An item linked to Bring! before anything about
   * its amount was agreed (`bring_spec` still empty, i.e. before the first
   * sync since that column exists) records what it had until now as agreed,
   * so the sync sees the change as made here and sends it.
   */
  /** `failMessage`: the one toast a failed save shows (default: the generic one). */
  const save = async (item: OfflineShoppingItem, patch: ItemPatch, failMessage = messages.updateFailed): Promise<boolean> => {
    const update: ItemPatch & {
      bring_item_id?: string | null;
      bring_checked?: boolean | null;
      bring_list_id?: string | null;
      bring_spec?: string | null;
    } = { ...patch };
    const amountOrNoteChanged =
      ("quantity" in patch && patch.quantity !== item.quantity) ||
      ("unit" in patch && patch.unit !== item.unit) ||
      ("notes" in patch && patch.notes !== item.notes);
    if (renameUnlinks(item, patch.name, twoWay)) {
      // A new name is a new item for Bring!: see renameUnlinks.
      Object.assign(update, UNLINKED);
    } else if (amountOrNoteChanged && item.bring_item_id && item.bring_spec == null) {
      // Linked before anything was agreed (before migration 127): record this
      // row's own previous value as the baseline. The sync then sees the edit
      // as made here and sends it — over a differing value in Bring! too,
      // which is right for a change the user just made by hand.
      update.bring_spec = bringSpecification(item);
    }
    try {
      await updateItem.mutateAsync({ id: item.id, ...update });
      after();
      return true;
    } catch {
      toast.error(failMessage);
      return false;
    }
  };

  /**
   * Put deleted items back. Deleted online and known to the server: the rows
   * go back under their own ids (unlinked from Bring!, see
   * restoredRowForUndo). Deleted offline, or never on the server: they are
   * added again through the normal path — content, not identity, so a delete
   * still waiting in the queue can never reach the new row.
   */
  const restore = async (snapshots: OfflineShoppingItem[], wasOnline: boolean) => {
    const back = snapshots.filter((i) => wasOnline && !i.id.startsWith("local_"));
    const again = snapshots.filter((i) => !back.includes(i));
    if (back.length > 0) {
      const { error } = await createClient()
        .from("shopping_items")
        .insert(back.map((i) => restoredRowForUndo(i)) as never);
      if (error) throw error;
    }
    for (const i of again) {
      const created = await createItem.mutateAsync({
        name: i.name,
        category: i.category ?? undefined,
        quantity: i.quantity,
        unit: i.unit,
        notes: i.notes,
        image_url: i.image_url,
        catalog_item_id: i.catalog_item_id,
        recipe_id: i.recipe_id,
        added_by: i.added_by,
      });
      if (i.checked) await updateItem.mutateAsync({ id: created.id, checked: true });
    }
    if (family?.id) await queryClient.invalidateQueries({ queryKey: queryKeys.shoppingItems(family.id) });
    changed();
  };

  const remove = async (item: OfflineShoppingItem): Promise<boolean> => {
    // Decided at delete time: a delete queued offline needs a re-create on
    // undo even if the device is back online when the toast is tapped.
    const wasOnline = isOnline;
    try {
      await deleteItem.mutateAsync(item.id);
    } catch {
      toast.error(messages.deleteFailed);
      return false;
    }
    after();
    showUndoToast({
      message: messages.itemDeleted,
      undoLabel: messages.undo,
      errorMessage: messages.undoFailed,
      onUndo: () => restore([item], wasOnline),
    });
    return true;
  };

  /**
   * "Erledigte löschen": every ticked item, with an undo. It used to delete
   * them all at once with neither, and shopping items have no recycle bin.
   */
  const clearChecked = async () => {
    const ticked = items.filter((i) => i.checked);
    if (ticked.length === 0) return;
    const wasOnline = isOnline;
    const gone: OfflineShoppingItem[] = [];
    for (const item of ticked) {
      try {
        await deleteItem.mutateAsync(item.id);
        gone.push(item);
      } catch {
        // The rest still go; the toast says how many.
      }
    }
    if (gone.length > 0) after();
    if (gone.length < ticked.length) toast.error(messages.clearedPartial(gone.length, ticked.length));
    if (gone.length === 0) return;
    showUndoToast({
      message: messages.cleared(gone.length),
      undoLabel: messages.undo,
      errorMessage: messages.undoFailed,
      onUndo: () => restore(gone, wasOnline),
    });
  };

  return { addText, addSuggestion, addScanned, toggle, save, remove, clearChecked };
}
