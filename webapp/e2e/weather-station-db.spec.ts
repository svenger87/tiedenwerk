import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIP_WITHOUT_DATABASE, dbContainer } from "./whole-database";

/** Migration 166 (a weather station's last two days) against the running database, inside BEGIN ... ROLLBACK, applied twice. */

test.skip(SKIP_WITHOUT_DATABASE, "no database container reachable, and no FAMILY_CODE promising a stack");

const MIGRATION = readFileSync(join(__dirname, "..", "docker", "migrations", "166_weather_station_history.sql"), "utf8");
const FAMILY = "0f0f0f0f-0000-4000-8000-0000000b1d66";

test("166: one row per family and time, server only, kept by a second run, gone with the family", () => {
  const sql = `
    DROP TABLE IF EXISTS public.weather_station_history;
    ${MIGRATION}
    INSERT INTO families (id, name, join_code) VALUES ('${FAMILY}', 'claude-station', 'CLWS' || upper(substr(md5(random()::text), 1, 6)));
    INSERT INTO weather_station_history VALUES ('${FAMILY}', '2026-12-01T10:00:00Z', 1008.2, 0);
    INSERT INTO weather_station_history VALUES ('${FAMILY}', '2026-12-01T10:00:00Z', 1, 1) ON CONFLICT DO NOTHING;
    ${MIGRATION}
    SELECT 'kept:' || count(*) || ':' || min(pressure_hpa) || ':' || min(temperature_c) FROM weather_station_history WHERE family_id = '${FAMILY}';
    SELECT 'rls:' || relrowsecurity FROM pg_class WHERE oid = 'public.weather_station_history'::regclass;
    SELECT 'roles:' || string_agg(r || '=' || has_table_privilege(r, 'public.weather_station_history', p), ',' ORDER BY r, p)
      FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r, unnest(ARRAY['SELECT', 'INSERT']) p;
    DELETE FROM families WHERE id = '${FAMILY}';
    SELECT 'left:' || count(*) FROM weather_station_history WHERE family_id = '${FAMILY}';`;
  const out = execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-v", "ON_ERROR_STOP=1"],
    { input: `BEGIN;\n${sql}\nROLLBACK;\n`, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  );
  expect(out).toContain("kept:1:1008.2:0");
  expect(out).toContain("rls:true");
  expect(out).toContain("roles:anon=false,anon=false,authenticated=false,authenticated=false,service_role=true,service_role=true");
  expect(out).toContain("left:0");
});
