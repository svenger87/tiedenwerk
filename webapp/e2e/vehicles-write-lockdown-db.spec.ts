import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { acquireWholeDatabase, dbContainer, releaseWholeDatabase } from "./whole-database";

/**
 * A car's rows are written by the server only
 * (migrations/125_vehicles_write_lockdown.sql): whether the screens and the
 * assistant may unlock the car (`config.allow_control`), and which of its
 * entities the server guards, are behind the settings PIN in
 * /api/vehicles — a family token going straight to /rest/v1 must not change
 * them, nor delete the car or add one. It still reads them.
 *
 * Against the stack's database, in a family of its own, removed afterwards.
 * Needs a running stack: FAMILY_CODE says there is one (e2e.yml sets it).
 */

test.skip(!process.env.FAMILY_CODE, "needs FAMILY_CODE: a running stack");
test.describe.configure({ mode: "serial" });

// The privileges are the whole database's: every test holds the
// whole-database lock and applies 125 first, as migrate.sh would.
const MIGRATION = readFileSync(join(process.cwd(), "docker", "migrations", "125_vehicles_write_lockdown.sql"), "utf8");
test.beforeEach(acquireWholeDatabase);
test.beforeEach(() => {
  psql(MIGRATION);
});
test.afterEach(releaseWholeDatabase);

const FAMILY = "c1a0de00-0125-4000-8000-00000000f001";
const CAR = "c1a0de00-0125-4000-8000-00000000ca01";

function psql(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-v", "ON_ERROR_STOP=1"],
    { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

/** The statement as a family token runs it: the role and the family_id claim PostgREST sets. */
function asFamily(role: "authenticated" | "anon", sql: string): { ok: boolean; out: string } {
  try {
    const out = psql(`BEGIN;
      SELECT set_config('request.jwt.claims', '{"family_id":"${FAMILY}"}', true);
      SET LOCAL ROLE ${role};
      ${sql}
      COMMIT;`);
    return { ok: true, out };
  } catch (e) {
    return { ok: false, out: String((e as { stderr?: string }).stderr ?? e) };
  }
}

function purge() {
  psql(`SELECT set_config('kinboard.hard_delete', 'on', false);
    DELETE FROM vehicles WHERE family_id = '${FAMILY}';
    DELETE FROM families WHERE id = '${FAMILY}';`);
}

const config = () => psql(`SELECT config::text FROM vehicles WHERE id = '${CAR}'`);

test.beforeAll(() => {
  purge();
  psql(`INSERT INTO families (id, name, join_code, setup_completed) VALUES ('${FAMILY}', 'claude-vehicles-lockdown', 'CLAUDEVLOCK1', true);
    INSERT INTO vehicles (id, family_id, vendor, nickname, config) VALUES
      ('${CAR}', '${FAMILY}', 'tesla', 'claude-vehicles-lockdown', '{"locked": "lock.model_y_lock"}');`);
});

test.afterAll(() => {
  purge();
  expect(psql(`SELECT count(*) FROM families WHERE id = '${FAMILY}'`)).toBe("0");
});

test("the privileges: the browser roles keep SELECT only", () => {
  for (const role of ["anon", "authenticated"]) {
    for (const priv of ["INSERT", "UPDATE", "DELETE"]) {
      expect(psql(`SELECT has_table_privilege('${role}', 'public.vehicles', '${priv}')`), `${role} ${priv}`).toBe("f");
    }
  }
  expect(psql(`SELECT has_table_privilege('authenticated', 'public.vehicles', 'SELECT')`)).toBe("t");
  expect(psql(`SELECT has_table_privilege('service_role', 'public.vehicles', 'UPDATE')`)).toBe("t");
});

test("a family token cannot switch control on, or take the lock out of the guard", () => {
  const on = asFamily("authenticated", `UPDATE vehicles SET config = config || '{"allow_control": true}'::jsonb WHERE id = '${CAR}';`);
  expect(on.ok).toBe(false);
  expect(on.out).toContain("permission denied for table vehicles");
  const repoint = asFamily("authenticated", `UPDATE vehicles SET config = '{"locked": "lock.other"}'::jsonb WHERE id = '${CAR}';`);
  expect(repoint.ok).toBe(false);
  expect(config()).toBe('{"locked": "lock.model_y_lock"}');
});

test("a family token cannot delete the car or add one", () => {
  const del = asFamily("authenticated", `DELETE FROM vehicles WHERE id = '${CAR}';`);
  expect(del.ok).toBe(false);
  expect(del.out).toContain("permission denied for table vehicles");
  const add = asFamily("authenticated",
    `INSERT INTO vehicles (family_id, vendor, nickname, config) VALUES ('${FAMILY}', 'tesla', 'claude-x', '{"allow_control": true}');`);
  expect(add.ok).toBe(false);
  expect(psql(`SELECT count(*) FROM vehicles WHERE family_id = '${FAMILY}'`)).toBe("1");
});

test("a family token still reads its car", () => {
  const read = asFamily("authenticated", `SELECT nickname FROM vehicles WHERE id = '${CAR}';`);
  expect(read.ok, read.out).toBe(true);
  expect(read.out).toContain("claude-vehicles-lockdown");
});

test("the migration runs again and changes nothing", () => {
  const grants = () => psql(`SELECT string_agg(grantee || ':' || privilege_type, ',' ORDER BY grantee, privilege_type)
    FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = 'vehicles' AND grantee IN ('anon', 'authenticated')`);
  const before = grants();
  psql(MIGRATION);
  psql(MIGRATION);
  expect(grants()).toBe(before);
});
