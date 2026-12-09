import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { codeOnly, sourcesIn } from "./source-helpers";

/**
 * The tasks page's rules that a screenshot cannot show, read off its source.
 * todos-page-ui.spec.ts drives the same page in a browser. No stack.
 */
const read = (file: string) => codeOnly(readFileSync(join(process.cwd(), "src/app/todos", file), "utf8"));
const all = codeOnly(sourcesIn("src/app/todos"));

test("a row has no delete of its own: delete is in the task's sheet, with the undo", () => {
  expect(read("todo-row.tsx")).not.toMatch(/Trash2|handleDeleteTask|deleteTodo/);
  const sheet = read("todo-sheet.tsx");
  expect(sheet).toContain("onDelete(target.id);");
  expect(read("page.tsx")).toContain("onDelete={(id) => void handleDeleteTask(id)}");
  const completion = read("use-todo-completion.ts");
  const handler = completion.slice(completion.indexOf("const handleDeleteTask"), completion.indexOf("const handleDeleteCompleted"));
  expect(handler).toContain("showUndoToast(");
});

test("one tick in flight waits on its own row only", () => {
  const row = read("todo-row.tsx");
  expect(row).toContain("disabled={pending}");
  expect(row).toContain("const pending = isPending(task.id);");
  expect(all).not.toContain("updateTodo.isPending}");
  expect(all).not.toContain("disabled={updateTodo.isPending");
});

test("Delete completed goes in batches, to the recycle bin, with an undo for what went", () => {
  const completion = read("use-todo-completion.ts");
  const handler = completion.slice(completion.indexOf("const handleDeleteCompleted"), completion.indexOf("return {", completion.indexOf("const handleDeleteCompleted")));
  expect(completion).toContain("const DELETE_BATCH = 100;");
  expect(handler).toContain("ids.slice(i, i + DELETE_BATCH)");
  expect(handler).toContain('.delete().eq("family_id", familyId).in("id", batch)');
  expect(handler).not.toContain("Promise.all");
  expect(handler).toContain('restoreFromBin(familyId, "todos", id)');
  expect(handler).toContain("for (const id of gone)");
  for (const locale of ["de", "en", "fr", "zh"]) {
    const messages = JSON.parse(readFileSync(join(process.cwd(), `messages/${locale}.json`), "utf8"));
    const text: string = messages.todos.deleteCompletedMessage;
    expect(text, locale).not.toMatch(/unwiderruflich|permanently|définitivement|永久/);
  }
});

test("a chore ticked today can be taken back; the database decides what to (129_todo_plain_take_back.sql)", () => {
  const completion = read("use-todo-completion.ts");
  expect(completion).toContain("if (recurring) return isDoneToday(task, new Date(), todayKey, timeZone);");
  // Only "take it back": a remembered time could read as a tick on a screen
  // that had not seen another screen's take-back yet.
  expect(completion).toContain("await updateTodo.mutateAsync({ id, last_completed: null });");
  expect(completion).not.toContain("before.current");
  // The browser no longer picks the tick to go back to from the log.
  expect(completion).not.toContain('.from("todo_events")');
});

test("while the list loads or fails, the header claims no numbers, and a failure shows after one retry", () => {
  const page = read("page.tsx");
  expect(page).toContain("subtitle={ready && (todos ?? []).length > 0 ? (");
  // A short grace: the first retry, not the fourth (~15 s).
  expect(page).toContain("const LOAD_GRACE_FAILURES = 2;");
  expect(page).toContain("todosQuery.failureCount >= LOAD_GRACE_FAILURES && !todos");
  expect(all).not.toContain("TodoProgressRing");
});

test("the form's fields are named by their labels", () => {
  const sheet = read("todo-sheet.tsx");
  for (const field of ["title", "person", "repeat", "date", "priority"]) {
    expect(sheet, field).toContain(`htmlFor={ids.${field}}`);
    expect(sheet, field).toContain(`id={ids.${field}}`);
  }
});

test("a plain chore done today has its own tooltip, not the turns one", () => {
  const row = read("todo-row.tsx");
  expect(row).toContain('turnDone ? t("toggleTooltipUndo") : doneToday ? t("toggleTooltipDoneToday")');
  for (const locale of ["de", "en", "fr", "zh"]) {
    const messages = JSON.parse(readFileSync(join(process.cwd(), `messages/${locale}.json`), "utf8"));
    expect(messages.todos.toggleTooltipDoneToday, locale).toBeTruthy();
  }
});

test("the person filter is remembered on this screen, per family", () => {
  const filters = read("use-todo-filters.ts");
  expect(filters).toContain("window.localStorage.setItem(key, value)");
  expect(filters).toContain("`${PERSON_FILTER_KEY}:${familyId}`");
});
