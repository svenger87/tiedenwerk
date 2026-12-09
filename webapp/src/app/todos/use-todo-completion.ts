import { useRef, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { useFamilyStore } from "@/stores/family-store";
import { showUndoToast } from "@/lib/undo-toast";
import { restoreFromBin } from "@/lib/recycle-bin";
import { createClient } from "@/lib/db/client";
import { queryKeys, type useDeleteTodo, type useUpdateTodo } from "@/hooks";
import { currentDay, isScheduled, isTurnOpen } from "@/lib/todo-turns";
import { isDoneToday } from "@/lib/todo-due";
import type { Person, Todo } from "@/types/database";
import { asksWhoDidIt } from "@/lib/done-by";

/**
 * The plain chore's tick before today's, to put back when today's is taken
 * back: the newest tick the task log (todo_events) holds from an earlier
 * day, or none -- then the chore reads as never done, which is due. The log
 * is the family's to read; the row keeps only its latest tick.
 */
async function tickBeforeToday(familyId: string, todoId: string, todayKey: string): Promise<string | null> {
  const db = createClient();
  const { data, error } = await db
    .from("todo_events")
    .select("at,day")
    .eq("family_id", familyId)
    .eq("todo_id", todoId)
    .eq("kind", "completed")
    .lt("day", todayKey)
    .order("at", { ascending: false })
    .limit(1);
  if (error) throw error;
  return (data?.[0] as { at: string } | undefined)?.at ?? null;
}

/**
 * Ticking, un-ticking and deleting tasks, with "Who did it?" for a tick
 * worth points and the undo after a delete.
 */
export function useTodoCompletion({
  todos,
  people,
  todayKey,
  timeZone,
  updateTodo,
  deleteTodo,
}: {
  todos: Todo[] | undefined;
  people: Person[] | undefined;
  todayKey: string;
  timeZone: string | undefined;
  updateTodo: ReturnType<typeof useUpdateTodo>;
  deleteTodo: ReturnType<typeof useDeleteTodo>;
}) {
  const t = useTranslations("todos");
  const tCommon = useTranslations("common");
  const queryClient = useQueryClient();
  const { family } = useFamilyStore();

  // "Who did it?" for a tick worth points (lib/done-by.ts). Un-ticking never
  // asks: it takes back whatever the tick recorded.
  const [pickingFor, setPickingFor] = useState<Todo | null>(null);
  // The rows whose tick is being saved. Only their own buttons wait: one
  // shared "saving" used to disable every tick on the page, and quick taps
  // on three chores dropped two of them.
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());
  const isPending = (id: string) => pendingIds.has(id);
  // A plain chore's last tick before the one made here, for a take-back
  // in this visit without asking the log.
  const before = useRef(new Map<string, string | null>());
  const [deletingCompleted, setDeletingCompleted] = useState(false);

  /** Whether a tap on this row takes a tick back rather than making one. */
  const isUnticking = (task: Todo) => {
    const recurring = !!task.recurrence && task.recurrence !== "once";
    if (isScheduled(task)) return currentDay(task, todayKey) !== null && !isTurnOpen(task, todayKey);
    if (recurring) return isDoneToday(task, new Date(), todayKey, timeZone);
    return task.completed;
  };

  const handleToggleTask = (task: Todo) => {
    if (isPending(task.id)) return;
    if (!isUnticking(task) && asksWhoDidIt(task, people ?? [])) {
      setPickingFor(task);
      return;
    }
    void toggleTask(task, null);
  };

  const toggleTask = async (task: Todo, doneBy: string | null) => {
    const { id, completed, recurrence } = task;
    const by = doneBy ? { done_by: doneBy } : {};
    setPendingIds((prev) => new Set(prev).add(id));
    try {
      if (isScheduled(task)) {
        // Taking turns or tracked: a tick marks the open day done, and a
        // second one takes it back while the day is open. The database
        // decides which day that is; our own day goes with it.
        const done = currentDay(task, todayKey) !== null && !isTurnOpen(task, todayKey);
        await updateTodo.mutateAsync({
          id,
          last_completed: done ? null : new Date().toISOString(),
          last_completed_day: todayKey,
          completed: false,
          ...by,
        });
        return;
      }
      // For recurring tasks, update last_completed instead of marking as completed
      if (recurrence && recurrence !== "once") {
        if (isDoneToday(task, new Date(), todayKey, timeZone)) {
          // Ticked today: a second tap takes it back, to the tick before.
          // The database keeps the day's points (117_todo_plain_tick.sql:
          // a tick moved back takes no award back), so a tick again today
          // pays nothing twice.
          const previous = before.current.has(id)
            ? before.current.get(id) ?? null
            : family?.id ? await tickBeforeToday(family.id, id, todayKey) : null;
          await updateTodo.mutateAsync({ id, last_completed: previous });
          before.current.delete(id);
          return;
        }
        before.current.set(id, task.last_completed);
        await updateTodo.mutateAsync({
          id,
          last_completed: new Date().toISOString(),
          last_completed_day: todayKey,
          completed: false,
          ...by,
        });
      } else {
        await updateTodo.mutateAsync({
          id,
          completed: !completed,
          ...by,
        });
      }
    } catch (err) {
      toast.error((err as { hint?: string })?.hint === "no_open_turn" ? t("noTurnOpen") : t("toggleFailed"));
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const handleDeleteTask = async (id: string) => {
    const taskSnapshot = (todos || []).find((task) => task.id === id);
    try {
      await deleteTodo.mutateAsync(id);
      if (taskSnapshot) {
        showUndoToast({
          message: t("todoDeleted"),
          undoLabel: tCommon("undo"),
          errorMessage: tCommon("undoFailed"),
          onUndo: async () => {
            if (!family?.id) throw new Error("no family");
            await restoreFromBin(family.id, "todos", taskSnapshot.id);
            queryClient.invalidateQueries({ queryKey: queryKeys.todos(family.id) });
          },
        });
      }
    } catch {
      toast.error(t("deleteFailed"));
    }
  };

  /**
   * "Delete completed": one request for all of them, so it is all or
   * nothing -- one DELETE per task let some go and others stay when one
   * failed. They go to the recycle bin, and the toast brings them back.
   */
  const handleDeleteCompleted = async () => {
    const ids = (todos || []).filter((task) => task.completed).map((task) => task.id);
    if (ids.length === 0 || !family?.id) return;
    const familyId = family.id;
    setDeletingCompleted(true);
    try {
      const db = createClient();
      const { error } = await db.from("todos").delete().eq("family_id", familyId).in("id", ids);
      if (error) throw error;
      void queryClient.invalidateQueries({ queryKey: queryKeys.todos(familyId) });
      void queryClient.invalidateQueries({ queryKey: ["todo-events", familyId] });
      showUndoToast({
        message: t("deleteCompletedToast", { count: ids.length }),
        undoLabel: tCommon("undo"),
        errorMessage: tCommon("undoFailed"),
        onUndo: async () => {
          for (const id of ids) await restoreFromBin(familyId, "todos", id);
          queryClient.invalidateQueries({ queryKey: queryKeys.todos(familyId) });
        },
      });
    } catch {
      toast.error(t("deleteCompletedFailed"));
    } finally {
      setDeletingCompleted(false);
    }
  };

  return {
    pickingFor,
    setPickingFor,
    handleToggleTask,
    toggleTask,
    isPending,
    handleDeleteTask,
    handleDeleteCompleted,
    deletingCompleted,
  };
}
