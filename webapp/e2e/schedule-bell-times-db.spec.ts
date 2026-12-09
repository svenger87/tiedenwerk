import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DB_CONTAINER, SKIP_WITHOUT_DATABASE, dbContainer } from "./whole-database";
import { DEFAULT_PERIODS } from "../src/lib/timetable";

/**
 * Migration 126 against the running database: a lesson follows its child's
 * bell times and its subject's name.
 *
 *   - Changing a child's own bell times moves that child's lessons, and no
 *     other child's.
 *   - Changing the family's list moves the lessons of every child without
 *     times of their own, and not those of a child with their own.
 *   - Clearing a child's own times puts their lessons back on the family's.
 *   - Only a period whose bell time changed moves, and only a lesson still
 *     on that period's old time: a lesson whose stored time already differs
 *     from its bell (entered before an earlier bell edit, which moved
 *     nothing, or renumbered by the pre-#246 settings page) stays put.
 *   - An own list with no usable bell time counts as none, as the app reads it.
 *   - Renaming a subject renames its lessons and its pack-list entry, and
 *     leaves another family's alone; not onto a name another subject has.
 *
 * Each test runs as the browser's role (`authenticated` with a family claim),
 * because that is who saves bell times and renames subjects, inside
 * BEGIN ... ROLLBACK, and leaves nothing behind.
 */

test.skip(SKIP_WITHOUT_DATABASE, "no database container reachable, and no FAMILY_CODE promising a stack");

function psql(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-v", "ON_ERROR_STOP=1"],
    { input: `BEGIN;\n${sql}\nROLLBACK;\n`, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

const OWN = "0f0f0f0f-0000-4000-8000-0000000be101";
const OTHER = "0f0f0f0f-0000-4000-8000-0000000be102";
const MIRA = "0f0f0f0f-0000-4000-8000-0000000be111";
const JONAS = "0f0f0f0f-0000-4000-8000-0000000be112";
const THEIRS = "0f0f0f0f-0000-4000-8000-0000000be113";

const day = (subject1: string, subject2: string) =>
  JSON.stringify([
    { period: 1, start: "08:00", end: "08:45", subject: subject1 },
    { period: 2, start: "08:50", end: "09:35", subject: subject2, room: "A12" },
  ]);

const seed = `
  INSERT INTO families (id, name, join_code) VALUES
    ('${OWN}', 'claude-bells-own', 'CLBE' || upper(substr(md5(random()::text), 1, 6))),
    ('${OTHER}', 'claude-bells-other', 'CLBE' || upper(substr(md5(random()::text), 1, 6)));
  INSERT INTO people (id, family_id, name, color, is_child) VALUES
    ('${MIRA}', '${OWN}', 'claude-Mira', '#a855f7', true),
    ('${JONAS}', '${OWN}', 'claude-Jonas', '#3b82f6', true),
    ('${THEIRS}', '${OTHER}', 'claude-Theirs', '#22c55e', true);
  INSERT INTO schedules (family_id, person_id, day_of_week, time_slots) VALUES
    ('${OWN}', '${MIRA}', 2, '${day("Erdkunde", "Sport")}'::jsonb),
    ('${OWN}', '${JONAS}', 2, '${day("Erdkunde", "Musik")}'::jsonb),
    ('${OTHER}', '${THEIRS}', 2, '${day("Erdkunde", "Sport")}'::jsonb);
  INSERT INTO subjects (family_id, name, color) VALUES
    ('${OWN}', 'Erdkunde', '#14b8a6'), ('${OTHER}', 'Erdkunde', '#14b8a6');
  INSERT INTO settings (family_id, key, value) VALUES
    ('${OWN}', 'schedule_pack_items', '[{"subject":"erdkunde","items":["Atlas"]},{"subject":"Sport","items":["Turnschuhe"]}]'::jsonb),
    ('${OTHER}', 'schedule_pack_items', '[{"subject":"Erdkunde","items":["Atlas"]}]'::jsonb);`;

const as = (family: string) => `SET LOCAL ROLE authenticated;
  SELECT set_config('request.jwt.claims', '${JSON.stringify({ role: "authenticated", family_id: family })}', true);`;
/** The server, which writes settings (PUT /api/settings): the browser's role cannot. */
const server = `RESET ROLE; SET LOCAL ROLE service_role;`;

/** "name:start-end,start-end" for a child's Tuesday. */
const times = (person: string, label: string) =>
  `SELECT '${label}:' || string_agg((s ->> 'start') || '-' || (s ->> 'end'), ',' ORDER BY (s ->> 'period')::int)
     FROM schedules sc, jsonb_array_elements(sc.time_slots) s WHERE sc.person_id = '${person}';`;
const subjects = (person: string, label: string) =>
  `SELECT '${label}:' || string_agg(s ->> 'subject', ',' ORDER BY (s ->> 'period')::int)
     FROM schedules sc, jsonb_array_elements(sc.time_slots) s WHERE sc.person_id = '${person}';`;

const OWN_BELLS = JSON.stringify([
  { num: 1, start: "07:45", end: "08:30" },
  { num: 2, start: "08:35", end: "09:20" },
]);
const FAMILY_BELLS = JSON.stringify([
  { num: 1, start: "08:10", end: "08:55" },
  { num: 2, start: "09:00", end: "09:45" },
  { num: 3, start: "10:00", end: "10:45" },
]);

test("a child's own bell times move that child's lessons and nobody else's", () => {
  const out = psql(`${seed}
    ${as(OWN)}
    UPDATE people SET schedule_periods = '${OWN_BELLS}'::jsonb WHERE id = '${MIRA}';
    ${times(MIRA, "mira")}
    ${times(JONAS, "jonas")}
    SELECT 'room:' || (time_slots -> 1 ->> 'room') FROM schedules WHERE person_id = '${MIRA}';`);
  expect(out).toContain("mira:07:45-08:30,08:35-09:20");
  expect(out).toContain("jonas:08:00-08:45,08:50-09:35");
  // Only the times move: subject, room and period stay.
  expect(out).toContain("room:A12");
});

test("the family's list moves every child without their own, and not one with", () => {
  const out = psql(`${seed}
    ${as(OWN)}
    UPDATE people SET schedule_periods = '${OWN_BELLS}'::jsonb WHERE id = '${MIRA}';
    ${server}
    INSERT INTO settings (family_id, key, value) VALUES ('${OWN}', 'schedule_periods', '${FAMILY_BELLS}'::jsonb)
      ON CONFLICT (family_id, key) DO UPDATE SET value = EXCLUDED.value;
    ${times(MIRA, "mira")}
    ${times(JONAS, "jonas")}
    UPDATE settings SET value = '[{"num":1,"start":"08:20","end":"09:05"}]'::jsonb
     WHERE family_id = '${OWN}' AND key = 'schedule_periods';
    ${times(JONAS, "jonas-again")}
    RESET ROLE;
    ${times(THEIRS, "theirs")}`);
  expect(out).toContain("mira:07:45-08:30,08:35-09:20");
  expect(out).toContain("jonas:08:10-08:55,09:00-09:45");
  // Period 2 has no bell time in the new list: it keeps the time it had.
  expect(out).toContain("jonas-again:08:20-09:05,09:00-09:45");
  expect(out).toContain("theirs:08:00-08:45,08:50-09:35");
});

test("clearing a child's own times puts their lessons back on the family's list (or the default)", () => {
  const out = psql(`${seed}
    ${as(OWN)}
    UPDATE people SET schedule_periods = '${OWN_BELLS}'::jsonb WHERE id = '${MIRA}';
    UPDATE people SET schedule_periods = NULL WHERE id = '${MIRA}';
    ${times(MIRA, "default")}
    ${server}
    INSERT INTO settings (family_id, key, value) VALUES ('${OWN}', 'schedule_periods', '${FAMILY_BELLS}'::jsonb);
    ${as(OWN)}
    UPDATE people SET schedule_periods = '${OWN_BELLS}'::jsonb WHERE id = '${MIRA}';
    UPDATE people SET schedule_periods = NULL WHERE id = '${MIRA}';
    ${times(MIRA, "family")}`);
  expect(out).toContain("default:08:00-08:45,08:50-09:35");
  expect(out).toContain("family:08:10-08:55,09:00-09:45");
});

test("renaming a subject renames its lessons and its pack-list entry, in this family only", () => {
  const out = psql(`${seed}
    ${as(OWN)}
    UPDATE subjects SET name = 'Geographie' WHERE family_id = '${OWN}' AND name = 'Erdkunde';
    ${subjects(MIRA, "mira")}
    ${subjects(JONAS, "jonas")}
    SELECT 'pack:' || value::text FROM settings WHERE family_id = '${OWN}' AND key = 'schedule_pack_items';
    RESET ROLE;
    ${subjects(THEIRS, "theirs")}
    SELECT 'theirs-pack:' || value::text FROM settings WHERE family_id = '${OTHER}' AND key = 'schedule_pack_items';`);
  expect(out).toContain("mira:Geographie,Sport");
  expect(out).toContain("jonas:Geographie,Musik");
  expect(out).toContain(`pack:[{"items": ["Atlas"], "subject": "Geographie"}, {"items": ["Turnschuhe"], "subject": "Sport"}]`);
  expect(out).toContain("theirs:Erdkunde,Sport");
  expect(out).toContain(`theirs-pack:[{"items": ["Atlas"], "subject": "Erdkunde"}]`);
});

test("only a changed period moves, and only a lesson still on its old time", () => {
  // Jonas's Tuesday as a household that has used the app for a while: the
  // 2nd lesson was entered before the school moved it to 08:55 (the bell edit
  // then moved nothing), and the bus, stored as period 3 by the pre-#246
  // renumbering, is at 17:00 while period 3 rings at 09:50.
  const legacy = JSON.stringify([
    { period: 1, start: "08:00", end: "08:45", subject: "Erdkunde" },
    { period: 2, start: "08:50", end: "09:35", subject: "Musik" },
    { period: 3, start: "17:00", end: "17:45", subject: "Bus" },
  ]);
  const before = JSON.stringify([
    { num: 1, start: "08:00", end: "08:45" },
    { num: 2, start: "08:55", end: "09:40" },
    { num: 3, start: "09:50", end: "10:35" },
  ]);
  const firstMoves = JSON.stringify([
    { num: 1, start: "07:55", end: "08:40" },
    { num: 2, start: "08:55", end: "09:40" },
    { num: 3, start: "09:50", end: "10:35" },
  ]);
  const thirdMoves = JSON.stringify([
    { num: 1, start: "07:55", end: "08:40" },
    { num: 2, start: "08:55", end: "09:40" },
    { num: 3, start: "09:55", end: "10:40" },
  ]);
  const out = psql(`${seed}
    UPDATE schedules SET time_slots = '${legacy}'::jsonb WHERE person_id = '${JONAS}';
    ${server}
    INSERT INTO settings (family_id, key, value) VALUES ('${OWN}', 'schedule_periods', '${before}'::jsonb);
    ${times(JONAS, "saved")}
    UPDATE settings SET value = '${firstMoves}'::jsonb WHERE family_id = '${OWN}' AND key = 'schedule_periods';
    ${times(JONAS, "first")}
    UPDATE settings SET value = '${thirdMoves}'::jsonb WHERE family_id = '${OWN}' AND key = 'schedule_periods';
    ${times(JONAS, "third")}
    ${as(OWN)}
    UPDATE people SET schedule_periods = '${OWN_BELLS}'::jsonb WHERE id = '${JONAS}';
    ${times(JONAS, "own")}`);
  // The first saved list, from the default: period 2 moved from 08:50 to
  // 08:55 and its lesson was still on 08:50, so it goes; period 1 and 3 did
  // not change, and the bus is not on a bell time anyway.
  expect(out).toContain("saved:08:00-08:45,08:55-09:40,17:00-17:45");
  // Period 1 moves: its lesson goes; nothing else is touched.
  expect(out).toContain("first:07:55-08:40,08:55-09:40,17:00-17:45");
  // Period 3 moves: the bus is not on 09:50, so it stays at 17:00.
  expect(out).toContain("third:07:55-08:40,08:55-09:40,17:00-17:45");
  // Own times of 07:45 and 08:35, nothing for 3: the bus still stays.
  expect(out).toContain("own:07:45-08:30,08:35-09:20,17:00-17:45");
});

test("an own list with no usable bell time counts as none", () => {
  const out = psql(`${seed}
    ${as(OWN)}
    UPDATE people SET schedule_periods = '[{"num":1,"start":"","end":""}]'::jsonb WHERE id = '${MIRA}';
    ${times(MIRA, "unusable")}
    ${server}
    INSERT INTO settings (family_id, key, value) VALUES ('${OWN}', 'schedule_periods', '${FAMILY_BELLS}'::jsonb);
    ${times(MIRA, "family")}`);
  expect(out).toContain("unusable:08:00-08:45,08:50-09:35");
  // She follows the family's list, as the app shows her.
  expect(out).toContain("family:08:10-08:55,09:00-09:45");
});

test("a rename onto a name another subject has merges nothing", () => {
  const out = psql(`${seed}
    INSERT INTO subjects (family_id, name, color) VALUES ('${OWN}', 'Sport', '#22c55e');
    ${as(OWN)}
    UPDATE subjects SET name = 'sport' WHERE family_id = '${OWN}' AND name = 'Erdkunde';
    ${subjects(MIRA, "mira")}
    SELECT 'pack:' || value::text FROM settings WHERE family_id = '${OWN}' AND key = 'schedule_pack_items';`);
  expect(out).toContain("mira:Erdkunde,Sport");
  expect(out).toContain(`pack:[{"items": ["Atlas"], "subject": "erdkunde"}`);
});

test("a rename leaves the lessons alone while another subject still has the old name", () => {
  const out = psql(`${seed}
    INSERT INTO subjects (family_id, name, color) VALUES ('${OWN}', 'Erdkunde', '#000000');
    ${as(OWN)}
    UPDATE subjects SET name = 'Geographie'
     WHERE id = (SELECT id FROM subjects WHERE family_id = '${OWN}' AND name = 'Erdkunde' ORDER BY created_at, id LIMIT 1);
    ${subjects(MIRA, "mira")}`);
  expect(out).toContain("mira:Erdkunde,Sport");
});

test("existing rows need nothing: the column is empty, the default list matches the app's", () => {
  const out = psql(`
    SELECT 'nullable:' || is_nullable || ':' || data_type FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'people' AND column_name = 'schedule_periods';
    SELECT 'default:' || public.schedule_family_periods('00000000-0000-4000-8000-000000000000')::text;`);
  expect(out).toContain("nullable:YES:jsonb");
  const defaults = JSON.parse(out.split("\n").find((l) => l.startsWith("default:"))!.slice("default:".length));
  expect(defaults).toEqual(DEFAULT_PERIODS);
  // The migration's own text carries the same list, for an install that reads it there.
  const sql = readFileSync(join(__dirname, "../docker/migrations/126_schedule_bell_times.sql"), "utf8");
  expect(sql).toContain(JSON.stringify(DEFAULT_PERIODS));
});

test("a list of bell times must be a list", () => {
  expect(DB_CONTAINER).not.toBeNull();
  const out = psql(`${seed}
    DO $$ BEGIN
      UPDATE people SET schedule_periods = '{"num":1}'::jsonb WHERE id = '${MIRA}';
      RAISE EXCEPTION 'an object was accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END $$;
    SELECT 'refused';`);
  expect(out).toContain("refused");
});
