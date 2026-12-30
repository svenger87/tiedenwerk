import { test, expect } from "@playwright/test";
import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIP_WITHOUT_DATABASE, dbContainer } from "./whole-database";

/**
 * Migration 165 (a device is registered once) against the running database.
 * It goes through, twice, where a household already has a device twice, and
 * leaves both entries as they are; and of two calls at the same moment, each
 * in a connection of its own, the second waits and gets the first one's entry.
 */

test.skip(SKIP_WITHOUT_DATABASE, "no database container reachable, and no FAMILY_CODE promising a stack");

const MIGRATION = readFileSync(join(__dirname, "..", "docker", "migrations", "165_register_device.sql"), "utf8");
const FAMILY = "0f0f0f0f-0000-4000-8000-0000000b1d65";
const newFamily = `INSERT INTO families (id, name, join_code) VALUES ('${FAMILY}', 'claude-register-device', 'CLRD' || upper(substr(md5(random()::text), 1, 6)));`;

const command = () => ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-v", "ON_ERROR_STOP=1"];
const psql = (sql: string) => execFileSync("docker", command(), { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
const inBackground = (sql: string) =>
  new Promise<string>((resolve, reject) => {
    const child = execFile("docker", command(), (error, stdout) => (error ? reject(error) : resolve(stdout.trim())));
    child.stdin!.end(sql);
  });

test("goes through where a device is there twice, touches neither, and answers with the older one", () => {
  const out = psql(`
    BEGIN;
    ${newFamily}
    INSERT INTO devices (family_id, name, hardware_id, created_at) VALUES
      ('${FAMILY}', 'claude-second', 'claude-twice', '2026-12-02T10:00:01Z'),
      ('${FAMILY}', 'claude-first', 'claude-twice', '2026-12-02T10:00:00Z');
    CREATE TEMP TABLE before AS SELECT * FROM devices WHERE family_id = '${FAMILY}';
    ${MIGRATION}
    ${MIGRATION}
    SELECT 'changed:' || count(*) FROM (SELECT * FROM before EXCEPT SELECT * FROM devices) d;
    SELECT 'is:' || name FROM register_device('${FAMILY}', 'claude-twice', 'claude-third');
    SELECT 'new:' || name || ',' || is_kiosk FROM register_device('${FAMILY}', 'claude-new', 'claude-new', p_is_kiosk => true);
    SELECT 'entries:' || count(*) FROM devices WHERE family_id = '${FAMILY}';
    SELECT 'may:' || string_agg(r || '=' || has_function_privilege(r, 'public.register_device(uuid,text,text,text,text,boolean)', 'EXECUTE'), ',' ORDER BY r)
      FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r;
    ROLLBACK;`);
  expect(out.split("\n").filter((l) => l.includes(":"))).toEqual([
    "changed:0", "is:claude-first", "new:claude-new,true", "entries:3", "may:anon=false,authenticated=false,service_role=true",
  ]);
});

test("the second of two calls waits for the first and gets its entry", async () => {
  psql(newFamily);
  try {
    const register = (name: string) => `SELECT id || ' ' || name FROM register_device('${FAMILY}', 'claude-at-once', '${name}');`;
    // The first one holds its transaction open until the second is waiting for it.
    const first = inBackground(`
      BEGIN;
      ${register("claude-one")}
      DO $$ BEGIN
        FOR i IN 1..200 LOOP
          EXIT WHEN EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND pg_backend_pid() = ANY (pg_blocking_pids(pid)));
          PERFORM pg_sleep(0.05);
        END LOOP;
      END $$;
      COMMIT;`);
    await expect
      .poll(() => psql("SELECT count(*) FROM pg_stat_activity WHERE query LIKE '%pg_blocking_pids(pid)%' AND pid <> pg_backend_pid();"))
      .toBe("1");
    const second = inBackground(register("claude-two"));
    const [one, two] = await Promise.all([first, second]);
    expect(one).toContain("claude-one");
    expect(two).toBe(one);
    expect(psql(`SELECT count(*) FROM devices WHERE family_id = '${FAMILY}';`)).toBe("1");
  } finally {
    psql(`SELECT delete_family('${FAMILY}');`);
  }
});
