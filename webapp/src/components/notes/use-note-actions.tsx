"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys, useDeleteNote, useNotes, useUpdateNote } from "@/hooks";
import type { Note } from "@/types/database";
import { useFamilyStore } from "@/stores/family-store";
import { showUndoToast } from "@/lib/undo-toast";
import { restoreFromBin } from "@/lib/recycle-bin";
import { ConfirmDestructive } from "@/components/confirm-destructive";
import { noteSnippet, wallNotice, type BoardNote, type WallNotice } from "@/lib/note-board";

/**
 * What a note can have done to it outside its sheet, the same on /notes, in
 * both Home widgets and on the wall card:
 *
 * - Delete asks first (`askDelete`, then the `deleteDialog` this returns,
 *   rendered once by the caller), and then shows a toast with Rückgängig: the
 *   note went to the recycle bin and comes back from there. The widget's
 *   dialog promised that undo for a long time without having it. A note
 *   comes back from the bin with the updated_at it had (migration 130), so
 *   the undo puts the wall back as it was; should the wall change all the
 *   same (it was edited meanwhile), a toast says so.
 * - The wall's ✕ (`takeOffWall`) unpins the note with an undo, and says which
 *   pinned note moves up in its place, so a stray tap in the kitchen is
 *   neither silent nor final.
 * - `wallMessage` words any change to the wall for the toasts the sheet shows.
 */
export function useNoteActions() {
  const t = useTranslations("notes");
  const tCommon = useTranslations("common");
  const { data: notes } = useNotes();
  const updateNote = useUpdateNote();
  const deleteNote = useDeleteNote();
  const queryClient = useQueryClient();
  const { family } = useFamilyStore();
  const [deleteTarget, setDeleteTarget] = useState<BoardNote | null>(null);
  // Run once the note is gone: the sheet closes then, not before, so
  // Abbrechen in the question leaves it open with its edits.
  const onDeleted = useRef<(() => void) | undefined>(undefined);
  const askDelete = (note: BoardNote, then?: () => void) => {
    onDeleted.current = then;
    setDeleteTarget(note);
  };

  const refresh = () => {
    if (family?.id) void queryClient.invalidateQueries({ queryKey: queryKeys.notes(family.id) });
  };

  /** The toast text for a change that moved the wall, or `fallback` when the wall stayed as it was. */
  const wallMessage = (notice: WallNotice, fallback: string, nowOnWall: string): string => {
    if (!notice) return fallback;
    if (notice.kind === "now-on-wall") return nowOnWall;
    if (notice.kind === "cleared") return t("toastOffWall");
    const snippet = noteSnippet(notice.next);
    return snippet === null ? t("toastOffWallNextDrawn") : t("toastOffWallNext", { snippet });
  };

  const confirmDelete = async () => {
    // Both taken now: the question closes on the click, which clears them.
    const target = deleteTarget;
    const then = onDeleted.current;
    if (!target) return;
    const notice = wallNotice(notes, { id: target.id, kind: "delete" });
    try {
      await deleteNote.mutateAsync(target.id);
      then?.();
      const replaced = notice?.kind === "replaced" ? noteSnippet(notice.next) : undefined;
      showUndoToast({
        message:
          notice?.kind === "replaced"
            ? replaced === null
              ? t("toastDeletedNextDrawn")
              : t("toastDeletedNext", { snippet: replaced ?? "" })
            : t("toastDeleted"),
        undoLabel: tCommon("undo"),
        errorMessage: tCommon("undoFailed"),
        onUndo: async () => {
          if (!family?.id) throw new Error("no family");
          // The wall as it is now, without the deleted note, against the
          // wall once the note is back as it was.
          const now = (queryClient.getQueryData<Note[]>(queryKeys.notes(family.id)) ?? notes ?? []).filter(
            (n) => n.id !== target.id,
          );
          const back = wallNotice(now, { id: target.id, kind: "restore", note: target });
          await restoreFromBin(family.id, "notes", target.id);
          refresh();
          if (back?.kind === "now-on-wall") toast.success(t("toastRestoredOnWall"));
        },
      });
    } catch {
      toast.error(t("toastDeleteFailed"));
    } finally {
      setDeleteTarget(null);
    }
  };

  /** The wall's ✕: unpin, say what the wall shows now, and offer to put it back. */
  const takeOffWall = async (note: BoardNote) => {
    const notice = wallNotice(notes, { id: note.id, kind: "pin", pinned: false });
    try {
      await updateNote.mutateAsync({ id: note.id, pinned: false });
    } catch {
      toast.error(t("toastPinFailed"));
      return;
    }
    showUndoToast({
      message: wallMessage(notice, t("toastOffWall"), t("toastOffWall")),
      undoLabel: tCommon("undo"),
      errorMessage: t("toastPinFailed"),
      // Pinning again stamps the note as the newest pinned one, so it is the
      // wall's pick again (pinnedWallNote), whatever moved up meanwhile.
      onUndo: async () => {
        await updateNote.mutateAsync({ id: note.id, pinned: true });
      },
    });
  };

  const deleteDialog = (
    <ConfirmDestructive
      open={!!deleteTarget}
      onOpenChange={(open) => {
        if (!open) {
          onDeleted.current = undefined;
          setDeleteTarget(null);
        }
      }}
      title={t("deleteTitle")}
      description={t("deleteDescription")}
      pending={deleteNote.isPending}
      onConfirm={() => void confirmDelete()}
    />
  );

  return { notes, askDelete, deleteDialog, takeOffWall, wallMessage, takingOff: updateNote.isPending };
}

export type NoteActions = ReturnType<typeof useNoteActions>;
