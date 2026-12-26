import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIP_WITHOUT_DATABASE, dbContainer } from "./whole-database";

/**
 * migrations/135_drop_covered_indexes.sql against the running database: the
 * eight indexes are gone, what they answered is still answered from an
 * index, and an index nothing else covers is left alone.
 *
 * The migration is applied before the tests, as migrate.sh would; the rest
 * runs inside BEGIN ... ROLLBACK.
 */

test.skip(SKIP_WITHOUT_DATABASE, "no database container reachable, and no FAMILY_CODE promising a stack");
test.describe.configure({ mode: "serial" });

const MIGRATION = readFileSync(join(__dirname, "..", "docker", "migrations", "135_drop_covered_indexes.sql"), "utf8");

function psql(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-v", "ON_ERROR_STOP=1"],
    { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}
const rolledBack = (sql: string) => psql(`BEGIN;\n${sql}\nROLLBACK;\n`);

const ID = "'c1a0de00-0135-4000-8000-000000000001'";
/** The dropped index, a lookup it served, and what must answer it now. */
const COVERED: [index: string, table: string, where: string, by: string][] = [
  ["idx_events_calendar", "events", `calendar_id = ${ID}`, "idx_events_calendar_caldav_href"],
  ["idx_settings_family", "settings", `family_id = ${ID}`, "settings_family_id_key_key"],
  ["idx_recipes_family", "recipes", `family_id = ${ID}`, "idx_recipes_(favorite|difficulty)"],
  ["idx_recipe_tags_family", "recipe_tags", `family_id = ${ID}`, "recipe_tags_family_id_name_key"],
  ["idx_meal_plans_family", "meal_plans", `family_id = ${ID}`, "meal_plans_family_id_week_start_key"],
  ["idx_item_catalog_family", "item_catalog", `family_id = ${ID}`, "item_catalog_family_id_name_normalized_key"],
  ["idx_notification_preferences_family", "notification_preferences", `family_id = ${ID}`, "notification_preferences_family_id_device_id_key"],
  ["idx_device_sessions_lookup", "device_sessions", "token_hash = 'x' AND revoked_at IS NULL", "device_sessions_token_hash_key"],
];

test.beforeAll(() => {
  psql(MIGRATION);
});

test("the covered indexes are gone, and a second run changes nothing", () => {
  psql(MIGRATION);
  expect(psql(`SELECT relname FROM pg_class WHERE relname IN (${COVERED.map(([i]) => `'${i}'`).join(",")});`)).toBe("");
});

for (const [, table, where, by] of COVERED) {
  test(`${table}: the lookup is answered from the wider index`, () => {
    // Test tables are small enough for a plain scan to win; what counts is that an index can answer.
    const plan = rolledBack(`SET LOCAL enable_seqscan = off;\nEXPLAIN SELECT * FROM public.${table} WHERE ${where};`);
    expect(plan).toMatch(/Index Cond/);
    expect(plan).toMatch(new RegExp(by));
  });
}

test("an index is dropped only once another covers it, and a unique one never", () => {
  const left = (label: string) => `SELECT '${label}:' || count(*) FROM pg_indexes WHERE tablename = 'claude_covered' AND indexname LIKE 'idx_%';`;
  const out = rolledBack(`
    CREATE TABLE public.claude_covered (family_id uuid, key text, live boolean);
    CREATE INDEX idx_settings_family ON public.claude_covered (family_id);
    CREATE INDEX claude_covered_other_order ON public.claude_covered (key, family_id);
    CREATE INDEX claude_covered_partial ON public.claude_covered (family_id, key) WHERE live;
    ${MIGRATION}
    ${left("not covered")}
    CREATE UNIQUE INDEX idx_recipe_tags_family ON public.claude_covered (family_id);
    CREATE UNIQUE INDEX claude_covered_wide ON public.claude_covered (family_id, key);
    ${MIGRATION}
    ${left("unique kept")}
    SELECT string_agg(indexname, ',') FROM pg_indexes WHERE tablename = 'claude_covered' AND indexname LIKE 'idx_%';`);
  expect(out.split("\n").filter(Boolean)).toEqual(["not covered:1", "unique kept:1", "idx_recipe_tags_family"]);
});
