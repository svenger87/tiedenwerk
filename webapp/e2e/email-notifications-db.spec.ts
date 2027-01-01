import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIP_WITHOUT_DATABASE, dbContainer } from "./whole-database";

/**
 * Migration 167 (who gets which notifications by mail) against the running
 * database, inside BEGIN ... ROLLBACK, applied twice.
 */
test.skip(SKIP_WITHOUT_DATABASE, "no database container reachable, and no FAMILY_CODE promising a stack");

const MIGRATION = readFileSync(join(__dirname, "..", "docker", "migrations", "167_email_notifications.sql"), "utf8");
const FAMILY = "0f0f0f0f-0000-4000-8000-000000167001";
const MIRA = "0f0f0f0f-0000-4000-8000-000000167011";

function psql(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-v", "ON_ERROR_STOP=1"],
    { input: `BEGIN;\n${sql}\nROLLBACK;\n`, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}
const seed = `
  INSERT INTO families (id, name, join_code) VALUES ('${FAMILY}', 'claude-mail', 'CLMAIL' || upper(substr(md5(random()::text), 1, 4)));
  INSERT INTO people (id, family_id, name, color) VALUES ('${MIRA}', '${FAMILY}', 'claude-Mira', '#a855f7');`;
const notification = (title: string) =>
  `INSERT INTO scheduled_notifications (family_id, notification_type, scheduled_for, title) VALUES ('${FAMILY}', 'todo_created', now(), '${title}');`;

test("both tables are the server's alone: a screen can neither read nor write an address", () => {
  const out = psql(`
    ${MIGRATION}
    SELECT 'roles:' || r || ':' || string_agg(has_table_privilege(r, 'public.' || t, p)::text, ',')
      FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r,
           unnest(ARRAY['person_email_settings', 'notification_email_deliveries']) t,
           unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
     GROUP BY r ORDER BY r;
    SELECT 'rls:' || bool_and(relrowsecurity) FROM pg_class WHERE relname IN ('person_email_settings', 'notification_email_deliveries');
    SELECT 'people:' || count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'people' AND column_name LIKE 'email%';`);
  const all = (answer: boolean) => Array(8).fill(String(answer)).join(",");
  expect(out.split("\n").filter((l) => /^(roles|rls|people):/.test(l))).toEqual([
    `roles:anon:${all(false)}`, `roles:authenticated:${all(false)}`, `roles:service_role:${all(true)}`, "rls:true", "people:0",
  ]);
});

test("what was queued before is settled, what comes after is not, and a second run keeps both", () => {
  const out = psql(`
    DROP TABLE IF EXISTS public.notification_email_deliveries, public.person_email_settings;
    ALTER TABLE public.scheduled_notifications DROP COLUMN IF EXISTS mail_checked;
    ${seed}
    ${notification("before")}
    ${MIGRATION}
    ${notification("after")}
    INSERT INTO person_email_settings (person_id, family_id, email) VALUES ('${MIRA}', '${FAMILY}', 'mira@example.invalid');
    ${MIGRATION}
    SELECT 'checked:' || string_agg(title || '=' || mail_checked, ',' ORDER BY title DESC) FROM scheduled_notifications WHERE family_id = '${FAMILY}';
    SELECT 'mails:' || email_notifications_enabled || ',' || email_todo_reminders FROM person_email_settings WHERE person_id = '${MIRA}';`);
  expect(out).toContain("checked:before=true,after=false");
  expect(out).toContain("mails:false,true");
});

test("a person gets a notification once, and nothing outlives a person deleted for good", () => {
  const deliver = `INSERT INTO notification_email_deliveries (family_id, notification_id, person_id)
    SELECT family_id, id, '${MIRA}' FROM scheduled_notifications WHERE family_id = '${FAMILY}' ON CONFLICT (notification_id, person_id) DO NOTHING;`;
  const out = psql(`
    ${MIGRATION}
    ${seed}
    ${notification("one")}
    INSERT INTO person_email_settings (person_id, family_id, email) VALUES ('${MIRA}', '${FAMILY}', 'mira@example.invalid');
    ${deliver}
    ${deliver}
    SELECT 'deliveries:' || count(*) || ':' || min(status) FROM notification_email_deliveries WHERE family_id = '${FAMILY}';
    SET LOCAL kinboard.hard_delete = 'on';
    DELETE FROM people WHERE id = '${MIRA}';
    SELECT 'left:' || (SELECT count(*) FROM notification_email_deliveries WHERE person_id = '${MIRA}')
                   || (SELECT count(*) FROM person_email_settings WHERE person_id = '${MIRA}');`);
  expect(out).toContain("deliveries:1:pending");
  expect(out).toContain("left:00");
});
