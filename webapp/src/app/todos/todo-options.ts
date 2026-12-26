import {
  Repeat,
  Repeat1,
  Repeat2,
  CalendarClock,
  CalendarDays,
  type LucideIcon,
} from "lucide-react";
import { formatRecurrenceDays, recurrenceWeekdays } from "@/lib/todo-recurrence";

// Priority types and config
export type Priority = "low" | "medium" | "high";
// "custom" is the form's name for picked weekdays; it is stored as "days:MO,TU,...".
export type RecurrenceType = "once" | "daily" | "weekly" | "biweekly" | "monthly" | "custom";

export const RECURRENCE_ICON_MAP: Record<RecurrenceType, LucideIcon | null> = {
  once: null,
  daily: Repeat,
  weekly: Repeat1,
  biweekly: Repeat2,
  monthly: CalendarClock,
  custom: CalendarDays,
};

// The form's choice as stored: picked days become "days:MO,TU,..." -- or
// "daily" when all seven are picked.
export const storedRecurrence = (type: RecurrenceType, days: number[]) =>
  type === "custom" ? formatRecurrenceDays(days) ?? "once" : type;

// The two options only mean anything on a repeating task; a rotation with
// nobody in it is no rotation.
export const turnFields = (type: RecurrenceType, turns: string[] | null, track: boolean) =>
  type === "once"
    ? { rotation_person_ids: null, track_completion: false }
    : { rotation_person_ids: turns && turns.length > 0 ? turns : null, track_completion: track };

/** The person picker's "Nobody": a Radix Select item cannot have an empty value. */
export const NOBODY = "none";

/** What the task sheet edits; `person` is "" for nobody, `dueDate` undefined for no date. */
export interface TodoFormFields {
  title: string;
  person: string;
  dueDate: Date | undefined;
  priority: Priority;
  recurrence: RecurrenceType;
  days: number[];
  icon: string;
  points: number;
  turns: string[] | null;
  track: boolean;
  inEvents: boolean;
}

export const EMPTY_TODO_FORM: TodoFormFields = {
  title: "",
  person: "",
  dueDate: undefined,
  priority: "medium",
  recurrence: "once",
  days: [],
  icon: "",
  points: 0,
  turns: null,
  track: false,
  inEvents: false,
};

/**
 * A stored day ("YYYY-MM-DD") as the calendar picker's Date: that day at
 * local midnight. `new Date("2026-12-10")` is midnight UTC, which west of
 * Greenwich is the evening before, and the form showed and saved the day
 * before.
 */
export function dateOfDayKey(key: string | null | undefined): Date | undefined {
  const m = key ? /^(\d{4})-(\d{2})-(\d{2})/.exec(key) : null;
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : undefined;
}

/** The picker's Date as a stored day, in the screen's calendar (it was picked there). */
export function dayKeyOfDate(date: Date | undefined): string | null {
  if (!date) return null;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** The sheet's fields for a task being edited. */
export function fieldsFromTodo(todo: {
  title: string;
  person_id: string | null;
  due_date: string | null;
  priority: string | null;
  recurrence: string | null;
  icon: string | null;
  points: number | null;
  rotation_person_ids: string[] | null;
  track_completion: boolean | null;
  show_in_events: boolean | null;
}): TodoFormFields {
  const pickedDays = recurrenceWeekdays(todo.recurrence);
  return {
    title: todo.title,
    person: todo.person_id || "",
    dueDate: dateOfDayKey(todo.due_date),
    priority: (todo.priority as Priority) || "medium",
    recurrence: pickedDays ? "custom" : (todo.recurrence as RecurrenceType) || "once",
    days: pickedDays ?? [],
    icon: todo.icon || "",
    points: todo.points || 0,
    turns: todo.rotation_person_ids?.length ? todo.rotation_person_ids : null,
    track: Boolean(todo.track_completion),
    inEvents: Boolean(todo.show_in_events),
  };
}

/**
 * The row the sheet writes. Nobody and no date are written as null, so
 * either can be taken off a task again (there was no way to, once set).
 */
export function todoPayload(f: TodoFormFields) {
  return {
    title: f.title.trim(),
    person_id: f.person && f.person !== NOBODY ? f.person : null,
    due_date: dayKeyOfDate(f.dueDate),
    priority: f.priority,
    recurrence: storedRecurrence(f.recurrence, f.days),
    icon: f.icon || null,
    points: f.points,
    show_in_events: f.inEvents,
    ...turnFields(f.recurrence, f.turns, f.track),
  };
}

/**
 * What an edit writes: the fields changed since the sheet opened, so a date
 * another screen moved meanwhile is not put back by a corrected title. How a
 * task repeats, whose turns it takes and whether it is tracked depend on each
 * other and go together.
 */
export function todoChanges(opened: TodoFormFields, now: TodoFormFields): Partial<ReturnType<typeof todoPayload>> {
  const before = todoPayload(opened);
  const after = todoPayload(now);
  const differs = (key: keyof typeof after) => JSON.stringify(before[key]) !== JSON.stringify(after[key]);
  const repetition: (keyof typeof after)[] = ["recurrence", "rotation_person_ids", "track_completion"];
  const together = repetition.some(differs);
  return Object.fromEntries(
    Object.entries(after).filter(([key]) =>
      repetition.includes(key as keyof typeof after) ? together : differs(key as keyof typeof after)),
  );
}

/** Whether anything under "More" differs from a new task's: the sheet opens it then. */
export function usesMore(f: TodoFormFields): boolean {
  return f.priority !== "medium" || (f.recurrence !== "once" && (f.turns !== null || f.track))
    || Boolean(f.icon) || f.points > 0 || f.inEvents;
}

/** Why the sheet's save button is off: no title, no picked day, or turns with nobody in them. */
export function cannotSave(f: TodoFormFields): boolean {
  return !f.title.trim() || (f.recurrence === "custom" && f.days.length === 0) || (f.recurrence !== "once" && f.turns?.length === 0);
}
