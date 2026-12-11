import { test, expect } from "@playwright/test";
import { execFileSync } from "child_process";
import {
  acquireWholeDatabase,
  releaseWholeDatabase,
  dbContainer,
  SKIP_WITHOUT_DATABASE,
} from "./whole-database";

/**
 * migrations/130_notes_bin_keeps_updated_at.sql against a real database.
 * Home and the screensaver show the pinned note updated most recently, and
 * every UPDATE used to stamp updated_at -- the soft delete and the restore
 * from the recycle bin too. So undoing the delete of a pinned note that was
 * not on the wall silently put it there. Now a note goes into the bin and
 * comes back with the updated_at it had; any other change is stamped as
 * before.
 */

function psql(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-v", "ON_ERROR_STOP=1"],
    { encoding: "utf8", input: sql },
  ).trim();
}

/** Applied before every test, inside the lock. Idempotent; a stack applies it at boot. */
function applyMigration(): void {
  execFileSync("bash", ["-c",
    `docker exec -i ${dbContainer()} psql -U postgres -d postgres -q -v ON_ERROR_STOP=1 < webapp/docker/migrations/130_notes_bin_keeps_updated_at.sql`],
    { cwd: process.cwd().replace(/\/webapp$/, ""), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

test.skip(SKIP_WITHOUT_DATABASE, "no database container reachable, and no FAMILY_CODE promising a stack");
test.beforeEach(async () => {
  await acquireWholeDatabase();
  applyMigration();
});
test.afterEach(releaseWholeDatabase);

const families: string[] = [];
test.afterAll(async () => {
  await acquireWholeDatabase();
  try {
    for (const id of families) {
      psql(`SELECT set_config('kinboard.hard_delete', 'on', false); DELETE FROM notes WHERE family_id = '${id}'; DELETE FROM families WHERE id = '${id}';`);
    }
  } finally {
    releaseWholeDatabase();
  }
});

function makeFamily(): string {
  const id = psql(`INSERT INTO families (name, join_code) VALUES ('notes-bin-test', 'NB' || upper(substr(md5(random()::text), 1, 8))) RETURNING id;`);
  families.push(id);
  return id;
}

/** A pinned note stamped `hoursAgo` hours back, its id. */
function addNote(family: string, content: string, hoursAgo: number): string {
  return psql(`INSERT INTO notes (family_id, content, pinned, created_at, updated_at)
    VALUES ('${family}', '${content}', true, now() - interval '${hoursAgo} hours', now() - interval '${hoursAgo} hours') RETURNING id;`);
}
const stamp = (id: string) => psql(`SELECT updated_at FROM notes WHERE id = '${id}';`);
/** The note Home shows: the pinned, live note updated most recently (pinnedWallNote). */
const wall = (family: string) =>
  psql(`SELECT content FROM notes WHERE family_id = '${family}' AND pinned AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1;`);

test("a note goes into the bin and comes back with the updated_at it had", () => {
  const family = makeFamily();
  const id = addNote(family, "Geschenkideen", 48);
  const before = stamp(id);
  psql(`DELETE FROM notes WHERE id = '${id}';`);
  expect(psql(`SELECT deleted_at IS NOT NULL FROM notes WHERE id = '${id}';`)).toBe("t");
  expect(stamp(id)).toBe(before);
  psql(`UPDATE notes SET deleted_at = NULL WHERE id = '${id}';`);
  expect(stamp(id)).toBe(before);
});

test("undoing the delete of a pinned note that was not on the wall leaves the wall alone", () => {
  const family = makeFamily();
  addNote(family, "Oma kommt Samstag", 1);
  const other = addNote(family, "Geschenkideen", 48);
  expect(wall(family)).toBe("Oma kommt Samstag");
  psql(`DELETE FROM notes WHERE id = '${other}';`);
  psql(`UPDATE notes SET deleted_at = NULL WHERE id = '${other}';`);
  expect(wall(family)).toBe("Oma kommt Samstag");
});

test("every other change is stamped as before, a restore that also edits too", () => {
  const family = makeFamily();
  const id = addNote(family, "Milch", 48);
  const before = stamp(id);
  psql(`UPDATE notes SET content = 'Milch, Brot' WHERE id = '${id}';`);
  const edited = stamp(id);
  expect(edited > before).toBe(true);
  psql(`DELETE FROM notes WHERE id = '${id}';`);
  psql(`UPDATE notes SET deleted_at = NULL, pinned = false WHERE id = '${id}';`);
  expect(stamp(id) > edited).toBe(true);
});
