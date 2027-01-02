import { expect, test } from "@playwright/test";
import { createClient } from "../src/lib/db/client";
import { createAdminClient } from "../src/lib/db/server";
import { withTableDb } from "./helpers/table-db";

/** helpers/table-db.ts answers like the database, or says that it cannot: a wrong "nothing found" would keep other specs green. */

const db = withTableDb();
// Tables of no family's, so any name will do.
const from = (table: string) => createAdminClient().from(table as "events");
// A refused read is a request that failed, which the client would repeat for seven seconds: hence retry(false).

test("numbers are compared and sorted as numbers, dates as text", async () => {
  db.tables.things = [{ id: "a", n: 10, at: "2026-10-01" }, { id: "b", n: 9, at: "2026-09-01" }, { id: "c", n: null, at: null }];
  const ids = async (query: PromiseLike<{ data: unknown }>) => ((await query).data as Array<{ id: string }>).map((r) => r.id);
  expect(await ids(from("things").select("id").gt("n" as "id", 9))).toEqual(["a"]);
  expect(await ids(from("things").select("id").lte("n" as "id", 9))).toEqual(["b"]);
  expect(await ids(from("things").select("id").gte("at" as "id", "2026-09-15"))).toEqual(["a"]);
  expect(await ids(from("things").select("id").not("n" as "id", "is", null).order("n" as "id"))).toEqual(["b", "a"]);
});

test("a filter on an embedded table's column is refused, not answered with nothing", async () => {
  db.tables.events = [{ id: "e", calendar_id: "c" }];
  const { data, error } = await from("events").select("id, calendar:calendars!inner(id)").eq("calendar.family_id" as "id", "x").retry(false);
  expect(data).toBeNull();
  expect(error?.message).toContain("table-db does not know the filter calendar.family_id");
});

test("one joined with !inner under its own name is applied, and leaves the row out", async () => {
  db.tables.people = [{ id: "here", deleted_at: null }, { id: "binned", deleted_at: "2026-10-01" }];
  db.tables.things = [{ id: "a", person_id: "here" }, { id: "b", person_id: "binned" }, { id: "c", person_id: "gone" }];
  const read = (select: string) => from("things").select(select).is("people.deleted_at" as "id", null).retry(false);
  expect((await read("id, people!inner(deleted_at)")).data).toEqual([{ id: "a", people: { deleted_at: null } }]);
  // Without !inner the database keeps the row and empties the embedded one: not known here.
  expect((await read("id, people(deleted_at)")).error?.message).toContain("does not know the filter people.deleted_at");
});

test("a write says whether the server or a screen made it", async () => {
  await from("things").insert({ id: "a" } as never);
  await createClient().from("things" as "events").update({ title: "b" }).eq("id", "a");
  expect(db.writes.map((w) => [w.method, w.by])).toEqual([["POST", "server"], ["PATCH", "screen"]]);
});

test("a second row with the same key is refused where the table has one", async () => {
  const add = () => from("integration_idempotency").insert({ family_id: "f", idempotency_key: "k" } as never);
  expect((await add()).error).toBeNull();
  expect((await add()).error?.code).toBe("23505");
  expect(db.rows("integration_idempotency")).toHaveLength(1);
});

test("order goes by every column asked for, and like by its wildcard", async () => {
  db.tables.things = [{ id: "b", at: 1 }, { id: "c", at: 0 }, { id: "a", at: 1 }, { id: "a.b_x", at: 2 }];
  const { data } = await from("things").select("id").order("at" as "id").order("id");
  expect(data).toEqual([{ id: "c" }, { id: "a" }, { id: "b" }, { id: "a.b_x" }]);
  expect((await from("things").select("id").like("id", "a.b%")).data).toEqual([{ id: "a.b_x" }]);
  expect((await from("things").select("id").like("id", "a")).data).toEqual([{ id: "a" }]);
});
