import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIP_WITHOUT_DATABASE, dbContainer } from "./whole-database";

/**
 * Migration 168 against the running database: birthdays entered without a
 * year before migration 102 carry the year of entry and read as "turns 1"
 * from the next New Year on. It marks them as "year not known", changes no
 * date, and a second run leaves the family's answers alone.
 *
 * Each test runs inside BEGIN ... ROLLBACK and leaves nothing behind.
 */

test.skip(SKIP_WITHOUT_DATABASE, "no database container reachable, and no FAMILY_CODE promising a stack");

const NAME = "168_birthday_blank_years.sql";
const MIGRATION = readFileSync(join(__dirname, "..", "docker", "migrations", NAME), "utf8");
const FAMILY = "0f0f0f0f-0000-4000-8000-0000000b1d68";

function psql(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "supabase_admin", "-d", "postgres", "-tA", "-q", "-v", "ON_ERROR_STOP=1"],
    { input: `BEGIN;\n${sql}\nROLLBACK;\n`, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

/** A family as it was when 102 reached it on 2 December 2026, with 168 still to come. */
const BEFORE = `
  DELETE FROM tiedenwerk.schema_migrations WHERE name = '${NAME}';
  UPDATE tiedenwerk.schema_migrations SET applied_at = '2026-12-02 06:43+01' WHERE name = '102_birthday_year_known.sql';
  INSERT INTO families (id, name, join_code) VALUES ('${FAMILY}', 'claude-blank-years', 'CLBL' || upper(substr(md5(random()::text), 1, 6)));
  INSERT INTO birthdays (family_id, name, date, created_at, deleted_at) VALUES
    ('${FAMILY}', 'Ahead',     '2026-07-13', '2026-04-07', NULL),
    ('${FAMILY}', 'Baby',      '2026-02-12', '2026-04-07', NULL),
    ('${FAMILY}', 'Binned',    '2026-03-01', '2026-04-07', '2026-05-01'),
    ('${FAMILY}', 'Entered25', '2025-03-01', '2025-04-07', NULL),
    ('${FAMILY}', 'Jonna',     '2025-09-12', '2026-04-07', NULL),
    ('${FAMILY}', 'Later',     '2026-12-09', '2026-12-10', NULL),
    ('${FAMILY}', 'Yearless',  '2400-02-29', '2026-12-10', NULL);`;
const rows = (label: string) =>
  `SELECT '${label}:' || string_agg(name || ' ' || date || ' ' || year_known, ', ' ORDER BY name) FROM birthdays WHERE family_id = '${FAMILY}';`;
const RECORD = `INSERT INTO tiedenwerk.schema_migrations (name, checksum) VALUES ('${NAME}', 'x');`;

test("marks what was entered in its own birth year before 102, and changes no date", () => {
  const out = psql(`${BEFORE} ${MIGRATION} ${rows("after")}`);
  expect(out).toContain(
    "after:Ahead 2026-07-13 false, Baby 2026-02-12 false, Binned 2026-03-01 false, Entered25 2025-03-01 false, "
    + "Jonna 2025-09-12 true, Later 2026-12-09 true, Yearless 2400-02-29 false",
  );
});

test("other writes keep the mark; the family's answer stands, also through a second run", () => {
  const out = psql(`${BEFORE} ${MIGRATION} ${RECORD}
    UPDATE birthdays SET image_url = '/x.webp', date = date WHERE family_id = '${FAMILY}' AND name = 'Ahead';
    UPDATE birthdays SET year_known = true WHERE family_id = '${FAMILY}' AND name = 'Baby';
    UPDATE birthdays SET date = '2400-03-01' WHERE family_id = '${FAMILY}' AND name = 'Entered25';
    UPDATE birthdays SET date = '1990-02-28' WHERE family_id = '${FAMILY}' AND name = 'Yearless';
    INSERT INTO birthdays (family_id, name, date, year_known) VALUES
      ('${FAMILY}', 'Restored', '2026-02-20', false), ('${FAMILY}', 'RestoredLie', '2400-02-20', true);
    ${MIGRATION} ${rows("again")}`);
  expect(out).toContain("Ahead 2026-07-13 false, Baby 2026-02-12 true,");
  expect(out).toContain("Entered25 2400-03-01 false");
  expect(out).toContain("Restored 2026-02-20 false, RestoredLie 2400-02-20 false, Yearless 1990-02-28 true");
});

test("the trigger function stays closed to the browser roles", () => {
  const out = psql(`${MIGRATION}
    SELECT 'exec:' || string_agg(has_function_privilege(r, 'public.birthdays_set_year_known()', 'EXECUTE')::text, ',')
      FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r;`);
  expect(out).toContain("exec:false,false,false");
});
