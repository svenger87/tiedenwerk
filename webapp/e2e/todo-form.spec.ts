import { expect, test } from "@playwright/test";
import {
  EMPTY_TODO_FORM,
  NOBODY,
  cannotSave,
  dateOfDayKey,
  fieldsFromTodo,
  todoPayload,
  usesMore,
} from "../src/app/todos/todo-options";

/**
 * The task sheet's fields (app/todos/todo-options.ts): what it fills from a
 * task, what it writes back, and when it opens "More" by itself. No stack.
 */

const stored = {
  title: "Fahrradlicht reparieren",
  person_id: "p-1",
  due_date: "2026-12-10",
  priority: "medium",
  recurrence: "once",
  icon: null,
  points: 0,
  rotation_person_ids: null,
  track_completion: false,
  show_in_events: false,
};

test("an assignee can be taken off again: Nobody is written as null", () => {
  const fields = { ...fieldsFromTodo(stored), person: NOBODY };
  expect(todoPayload(fields).person_id).toBeNull();
  expect(todoPayload({ ...fields, person: "" }).person_id).toBeNull();
  expect(todoPayload({ ...fields, person: "p-2" }).person_id).toBe("p-2");
});

test("a due date can be taken off again: No date is written as null", () => {
  const fields = { ...fieldsFromTodo(stored), dueDate: undefined };
  expect(todoPayload(fields).due_date).toBeNull();
});

test("the stored day comes back as the same day in any zone the screen is in", () => {
  // `new Date("2026-12-10")` is midnight UTC: the 9th in New York.
  const date = dateOfDayKey("2026-12-10")!;
  expect([date.getFullYear(), date.getMonth() + 1, date.getDate()]).toEqual([2026, 12, 10]);
  expect(todoPayload(fieldsFromTodo(stored)).due_date).toBe("2026-12-10");
});

test("a picked-days task opens as Custom days with its days", () => {
  const f = fieldsFromTodo({ ...stored, recurrence: "days:MO,WE,FR" });
  expect(f.recurrence).toBe("custom");
  expect(f.days).toEqual([1, 3, 5]);
  expect(todoPayload(f).recurrence).toBe("days:MO,WE,FR");
});

test("More opens by itself only when something in it is set", () => {
  expect(usesMore(EMPTY_TODO_FORM)).toBe(false);
  expect(usesMore(fieldsFromTodo(stored))).toBe(false);
  expect(usesMore({ ...EMPTY_TODO_FORM, priority: "high" })).toBe(true);
  expect(usesMore({ ...EMPTY_TODO_FORM, points: 5 })).toBe(true);
  expect(usesMore({ ...EMPTY_TODO_FORM, icon: "🧹" })).toBe(true);
  expect(usesMore({ ...EMPTY_TODO_FORM, inEvents: true })).toBe(true);
  expect(usesMore({ ...EMPTY_TODO_FORM, recurrence: "daily", turns: ["a"] })).toBe(true);
});

test("save stays off without a title, without picked days, or with turns and nobody in them", () => {
  expect(cannotSave(EMPTY_TODO_FORM)).toBe(true);
  const ok = { ...EMPTY_TODO_FORM, title: "x" };
  expect(cannotSave(ok)).toBe(false);
  expect(cannotSave({ ...ok, recurrence: "custom", days: [] })).toBe(true);
  expect(cannotSave({ ...ok, recurrence: "daily", turns: [] })).toBe(true);
  expect(cannotSave({ ...ok, recurrence: "daily", turns: ["a"] })).toBe(false);
  // A one-off ignores turns left over from switching back.
  expect(cannotSave({ ...ok, recurrence: "once", turns: [] })).toBe(false);
});
