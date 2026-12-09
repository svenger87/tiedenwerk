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

test("Delete completed is one request, to the recycle bin, with an undo", () => {
  const completion = read("use-todo-completion.ts");
  const handler = completion.slice(completion.indexOf("const handleDeleteCompleted"), completion.indexOf("return {", completion.indexOf("const handleDeleteCompleted")));
  expect(handler).toContain('.delete().eq("family_id", familyId).in("id", ids)');
  expect(handler).not.toContain("Promise.all");
  expect(handler).toContain('restoreFromBin(familyId, "todos", id)');
  for (const locale of ["de", "en", "fr", "zh"]) {
    const messages = JSON.parse(readFileSync(join(process.cwd(), `messages/${locale}.json`), "utf8"));
    const text: string = messages.todos.deleteCompletedMessage;
    expect(text, locale).not.toMatch(/unwiderruflich|permanently|définitivement|永久/);
  }
});

test("a chore ticked today can be taken back, to the tick before", () => {
  const completion = read("use-todo-completion.ts");
  expect(completion).toContain("if (recurring) return isDoneToday(task, new Date(), todayKey, timeZone);");
  expect(completion).toContain("await updateTodo.mutateAsync({ id, last_completed: previous });");
  expect(completion).toContain('.from("todo_events")');
});

test("while the list loads or fails, the header claims no numbers, and a failure shows at once", () => {
  const page = read("page.tsx");
  expect(page).toContain("subtitle={ready && (todos ?? []).length > 0 ? (");
  expect(page).toContain("todosQuery.failureCount > 0 && !todos");
  expect(all).not.toContain("TodoProgressRing");
});

test("the form's fields are named by their labels", () => {
  const sheet = read("todo-sheet.tsx");
  for (const field of ["title", "person", "repeat", "date", "priority"]) {
    expect(sheet, field).toContain(`htmlFor={ids.${field}}`);
    expect(sheet, field).toContain(`id={ids.${field}}`);
  }
});

test("the person filter is remembered on this screen, per family", () => {
  const filters = read("use-todo-filters.ts");
  expect(filters).toContain("window.localStorage.setItem(key, value)");
  expect(filters).toContain("`${PERSON_FILTER_KEY}:${familyId}`");
});
