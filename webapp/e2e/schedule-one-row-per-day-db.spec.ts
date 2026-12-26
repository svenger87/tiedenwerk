import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIP_WITHOUT_DATABASE, acquireWholeDatabase, dbContainer, releaseWholeDatabase } from "./whole-database";

/**
 * migrations/132_schedule_one_row_per_day.sql against the running database:
 * doubled days are joined without losing a lesson, a second run changes
 * nothing, and a second row for a day is refused.
 *
 * Everything happens inside BEGIN ... ROLLBACK, the migration's own
 * transaction lines left out, so nothing stays behind.
 */
test.skip(SKIP_WITHOUT_DATABASE, "no database container reachable, and no FAMILY_CODE promising a stack");
test.beforeEach(acquireWholeDatabase);
test.afterEach(releaseWholeDatabase);

const MIGRATION = readFileSync(join(process.cwd(), "docker", "migrations", "132_schedule_one_row_per_day.sql"), "utf8")
  .replace(/^(BEGIN|COMMIT);$/gm, "");

function psql(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-v", "ON_ERROR_STOP=1"],
    { input: `BEGIN;\n${sql}\nROLLBACK;\n`, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

const FAMILY = "0f0f0f0f-0000-4000-8000-000000132001";
const MIRA = "0f0f0f0f-0000-4000-8000-000000132011";
const JONAS = "0f0f0f0f-0000-4000-8000-000000132012";
const slots = (...lessons: [number, string][]) =>
  `'${JSON.stringify(lessons.map(([period, subject]) => ({ period, start: `0${7 + period}:00`, end: `0${7 + period}:45`, subject })))}'::jsonb`;

const seed = `
  DROP INDEX IF EXISTS schedules_one_row_per_day;
  INSERT INTO families (id, name, join_code) VALUES ('${FAMILY}', 'claude-one-row', 'CLONEROW32');
  INSERT INTO people (id, family_id, name, color, is_child) VALUES
    ('${MIRA}', '${FAMILY}', 'claude-Mira', '#a855f7', true), ('${JONAS}', '${FAMILY}', 'claude-Jonas', '#3b82f6', true);
  INSERT INTO schedules (family_id, person_id, day_of_week, created_at, time_slots) VALUES
    ('${FAMILY}', '${MIRA}', 1, '2026-12-01', ${slots([1, "Deutsch"], [2, "Sport"], [3, "Mathe"])}),
    ('${FAMILY}', '${MIRA}', 1, '2026-12-02', ${slots([2, "Musik"])}),
    ('${FAMILY}', '${MIRA}', 1, '2026-12-03', ${slots([4, "Kunst"])}),
    ('${FAMILY}', '${MIRA}', 2, '2026-12-01', ${slots([2, "Bio"], [1, "Kunst"])}),
    ('${FAMILY}', '${JONAS}', 1, '2026-12-01', '[]'::jsonb),
    ('${FAMILY}', '${JONAS}', 1, '2026-12-01', '[]'::jsonb);`;

const days = `SELECT p.name || ' ' || s.day_of_week || ' ' || coalesce((
    SELECT string_agg(l ->> 'subject', ',' ORDER BY n) FROM jsonb_array_elements(s.time_slots) WITH ORDINALITY AS x(l, n)), '-')
  FROM schedules s JOIN people p ON p.id = s.person_id WHERE s.family_id = '${FAMILY}' ORDER BY 1;`;

const EXPECTED = ["claude-Jonas 1 -", "claude-Mira 1 Deutsch,Musik,Mathe,Kunst", "claude-Mira 2 Bio,Kunst"];
const lines = (out: string) => out.split("\n").filter((line) => line.startsWith("claude-"));

test("doubled days become one row with every lesson; the same again on a second run", () => {
  expect(lines(psql(`${seed}\n${days}`))).toHaveLength(6);
  expect(lines(psql(`${seed}\n${MIGRATION}\n${days}`))).toEqual(EXPECTED);
  expect(lines(psql(`${seed}\n${MIGRATION}\n${MIGRATION}\n${days}`))).toEqual(EXPECTED);
});

test("a second row for a child's weekday is refused", () => {
  expect(() =>
    psql(`${seed}\n${MIGRATION}\nINSERT INTO schedules (family_id, person_id, day_of_week) VALUES ('${FAMILY}', '${MIRA}', 2);`),
  ).toThrow(/schedules_one_row_per_day/);
});
