import {
  dayKeyIn,
  isRecurring,
  isRecurringTaskDue,
  nextMonthlyDueKey,
  nextWeekdayDueDate,
  recurrenceWeekdays,
  type RecurringFields,
} from "@/lib/todo-recurrence";
import { toLocalDateKey } from "@/lib/local-date";
import { currentDay, dayKeyOf, dayNumber, isScheduled, isTurnOpen, nextTurnDay } from "@/lib/todo-turns";

/**
 * The task page's days: when a task is next due, what its row says about
 * that, which section it sits in and what the header counts.
 *
 * Everything here is a calendar day ("YYYY-MM-DD") in the family's zone.
 * The page used to add 7 × 24 hours to the moment of the last tick and round
 * the difference to now up to whole days, so a weekly chore done on Monday at
 * 11:00 read "In 6 Tagen" at 06:00 on Wednesday although it was five days
 * off, and a daylight-saving change moved it by an hour more. It also called
 * everything due today "overdue" from midnight on (in red), and a ticked-off
 * one-off with a past date "In -11 Tagen".
 */

export type DueTask = RecurringFields & {
  id: string;
  last_completed_day?: string | null;
};

/** Days between due days of a plain repeating task, as isRecurringTaskDue counts them. */
const INTERVAL_DAYS: Record<string, number> = { daily: 1, weekly: 7, biweekly: 14 };

/**
 * The day `todo` is next due, or null for a task without a date. In the past
 * while it is overdue. `todayKey` is the family's today (dayKeyIn(now, zone)).
 */
export function todoDueKey(todo: DueTask, now: Date, todayKey: string, timeZone: string | undefined | null): string | null {
  if (!isRecurring(todo)) return todo.due_date ? todo.due_date.slice(0, 10) : null;

  // Taking turns or tracked: the open day while it is not done, else the next.
  if (isScheduled(todo)) return nextTurnDay(todo, todayKey);

  // Picked weekdays: the first picked day since it was last done or made.
  const pickedDays = recurrenceWeekdays(todo.recurrence);
  if (pickedDays) {
    const date = nextWeekdayDueDate(todo, pickedDays, now, timeZone);
    // Built at local midnight from the day's own numbers: its local key is the day.
    return date ? toLocalDateKey(date) : null;
  }

  // Never done: due from its date, or from today.
  const last = todo.last_completed ? new Date(todo.last_completed) : null;
  if (!last || Number.isNaN(last.getTime())) return todo.due_date ? todo.due_date.slice(0, 10) : todayKey;

  // Monthly: the same date each month (lib/todo-recurrence.ts).
  if (todo.recurrence === "monthly") return nextMonthlyDueKey(todo, timeZone);

  const interval = INTERVAL_DAYS[todo.recurrence as string];
  if (!interval) return null;
  return dayKeyOf(dayNumber(dayKeyIn(last, timeZone)) + interval);
}

export type DueLabel =
  | { kind: "overdue"; days: number }
  | { kind: "today" }
  | { kind: "tomorrow" }
  | { kind: "inDays"; days: number }
  | { kind: "date" };

/**
 * What a row says about its day. Nothing for a ticked-off task: done is
 * done, whatever its date was.
 */
export function dueLabel(todo: Pick<DueTask, "completed">, dueKey: string | null, todayKey: string): DueLabel | null {
  if (todo.completed || !dueKey) return null;
  const days = dayNumber(dueKey) - dayNumber(todayKey);
  if (days < 0) return { kind: "overdue", days: -days };
  if (days === 0) return { kind: "today" };
  if (days === 1) return { kind: "tomorrow" };
  if (days <= 7) return { kind: "inDays", days };
  return { kind: "date" };
}

/** The family's day the task was last ticked on, from the tick itself. */
function lastTickDay(todo: DueTask, timeZone: string | undefined | null): string | null {
  const last = todo.last_completed ? new Date(todo.last_completed) : null;
  if (!last || Number.isNaN(last.getTime())) return null;
  return dayKeyIn(last, timeZone);
}

/**
 * True for a repeating task ticked off today that has not come round again:
 * its row keeps its place with a green check ("Heute erledigt") until it
 * does, and a second tap takes the tick back. Read from `last_completed`,
 * not `last_completed_day`: taking a plain chore's tick back moves the first
 * and the database leaves the second (migrations/117_todo_plain_tick.sql).
 */
export function isDoneToday(todo: DueTask, now: Date, todayKey: string, timeZone: string | undefined | null): boolean {
  if (todo.completed || !isRecurring(todo)) return false;
  if (lastTickDay(todo, timeZone) !== todayKey) return false;
  if (isScheduled(todo)) return currentDay(todo, todayKey) !== null && !isTurnOpen(todo, todayKey);
  return !isRecurringTaskDue(todo, now, timeZone);
}

export interface TodoSections<T> {
  overdue: T[];
  /** Repeating tasks that have come round, then the ones ticked off today. */
  recurring: T[];
  today: T[];
  upcoming: T[];
  completed: T[];
  /**
   * The header line, from the rows above: today = what is still open among
   * the repeating ones due and today's; overdue = the Overdue section; done =
   * every ticked row on the list (Erledigt, and the chores ticked today).
   */
  counts: { today: number; overdue: number; done: number };
}

/**
 * The list's sections. Each task lands in exactly one, in the order given
 * (the page sorts first).
 */
export function todoSections<T extends DueTask>(
  todos: readonly T[],
  now: Date,
  todayKey: string,
  timeZone: string | undefined | null,
): TodoSections<T> {
  const s: TodoSections<T> = { overdue: [], recurring: [], today: [], upcoming: [], completed: [], counts: { today: 0, overdue: 0, done: 0 } };
  const doneToday: T[] = [];
  for (const todo of todos) {
    if (todo.completed) { s.completed.push(todo); continue; }
    if (isDoneToday(todo, now, todayKey, timeZone)) { doneToday.push(todo); continue; }
    const due = todoDueKey(todo, now, todayKey, timeZone);
    if (due !== null && due < todayKey) s.overdue.push(todo);
    else if (isRecurringTaskDue(todo, now, timeZone)) s.recurring.push(todo);
    else if (due === todayKey) s.today.push(todo);
    else s.upcoming.push(todo);
  }
  s.counts = {
    today: s.recurring.length + s.today.length,
    overdue: s.overdue.length,
    done: s.completed.length + doneToday.length,
  };
  s.recurring.push(...doneToday);
  return s;
}
