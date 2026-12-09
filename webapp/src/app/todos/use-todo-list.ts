import { useMemo } from "react";
import { comparePriority } from "@/lib/todo-priority";
import { isRecurringTaskDue } from "@/lib/todo-recurrence";
import { matchesStatus, todoCounts } from "@/lib/todo-counts";
import { todoDueKey, todoSections } from "@/lib/todo-due";
import { todayPerson } from "@/lib/todo-turns";
import type { Person, Todo } from "@/types/database";
import type { TodoFilters } from "./use-todo-filters";

/**
 * The list as the page shows it: filtered, sorted, in its sections, and when
 * each task is next due (lib/todo-due.ts). todayKey is the family's day
 * (useFamilyTimeZone); every day here is counted on its calendar.
 */
export function useTodoList({
  todos,
  people,
  todayKey,
  timeZone,
  filterPerson,
  filterStatus,
  filterRecurrence,
}: {
  todos: Todo[] | undefined;
  people: Person[] | undefined;
  todayKey: string;
  timeZone: string | undefined;
} & Pick<TodoFilters, "filterPerson" | "filterStatus" | "filterRecurrence">) {
  const getPersonById = (id: string | null) =>
    people?.find((p) => p.id === id);
  // A rotating task is today's person's.
  const personOf = (task: Todo) => todayPerson(task, todayKey);
  // The day a task is next due, in the past while it is overdue.
  const dueKeyOf = (todo: Todo) => todoDueKey(todo, new Date(), todayKey, timeZone);

  // Filter tasks (memoized)
  const filteredTasks = useMemo(() => (todos || []).filter((task) => {
    if (filterPerson !== "all" && personOf(task) !== filterPerson) return false;
    // Open and done as the counts above the list say (lib/todo-counts.ts).
    if (!matchesStatus(task, filterStatus, new Date(), timeZone)) return false;
    if (filterRecurrence === "recurring" && (!task.recurrence || task.recurrence === "once")) return false;
    if (filterRecurrence === "once" && task.recurrence && task.recurrence !== "once") return false;
    return true;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- personOf reads todayKey, which is today
  }), [todos, filterPerson, filterStatus, filterRecurrence, todayKey, timeZone]);

  // Sort: incomplete first, then by priority, then by due day (memoized)
  const sortedTasks = useMemo(() => [...filteredTasks].sort((a, b) => {
    // Completed one-time tasks go to the bottom
    if (a.completed !== b.completed) return a.completed ? 1 : -1;

    // Due recurring tasks come first
    const aRecurringDue = isRecurringTaskDue(a, new Date(), timeZone);
    const bRecurringDue = isRecurringTaskDue(b, new Date(), timeZone);
    if (aRecurringDue !== bRecurringDue) return aRecurringDue ? -1 : 1;

    const byPriority = comparePriority(a, b);
    if (byPriority !== 0) return byPriority;

    const aDue = dueKeyOf(a);
    const bDue = dueKeyOf(b);
    if (aDue && bDue) return aDue < bDue ? -1 : aDue > bDue ? 1 : 0;
    return aDue ? -1 : bDue ? 1 : 0;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- dueKeyOf reads todayKey, which is today
  }), [filteredTasks, todayKey, timeZone]);

  // The sections, and the header line counted from them.
  const sections = useMemo(
    () => todoSections(sortedTasks, new Date(), todayKey, timeZone),
    [sortedTasks, todayKey, timeZone],
  );

  // Only "Delete completed" counts ticked-off rows, which is what it removes
  // (lib/todo-counts.ts): across the whole list, not the filtered one.
  const completedCount = useMemo(
    () => todoCounts(todos || [], new Date(), timeZone).completed,
  // eslint-disable-next-line react-hooks/exhaustive-deps -- todayKey moves the counts on with the day
    [todos, todayKey, timeZone],
  );

  return {
    getPersonById,
    personOf,
    dueKeyOf,
    sortedTasks,
    sections,
    completedCount,
  };
}
