import { test, expect } from "@playwright/test";
import { execFile, execFileSync } from "child_process";
import {
  acquireWholeDatabase,
  releaseWholeDatabase,
  dbContainer,
  SKIP_WITHOUT_DATABASE,
} from "./whole-database";

/**
 * migrations/134_allowance_pay_days.sql against a real database: an allowance
 * is booked for a pay day, at most once whatever is asked again and in
 * parallel; and `allowance_since`, before which no pay day counts as missed,
 * moves when the schedule changes, the allowance is switched on, or the child
 * comes back from the recycle bin. Which day is due is
 * lib/pocket-money/allowance.ts's (allowance-calendar.spec.ts).
 */

const args = (extra: string[] = []) =>
  ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-v", "ON_ERROR_STOP=1", ...extra];
const psql = (sql: string) => execFileSync("docker", args(), { encoding: "utf8", input: sql }).trim();
const psqlAsync = (sql: string) => new Promise<string>((resolve, reject) => {
  const child = execFile("docker", args(), { encoding: "utf8" }, (err, out) => (err ? reject(err) : resolve(out.trim())));
  child.stdin!.end(sql);
});
function applyMigration(): void {
  execFileSync("bash", ["-c",
    `docker exec -i ${dbContainer()} psql -U postgres -d postgres -q -v ON_ERROR_STOP=1 < docker/migrations/134_allowance_pay_days.sql`],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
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
      psql(`BEGIN; SELECT set_config('kinboard.hard_delete', 'on', true); DELETE FROM families WHERE id = '${id}'; COMMIT;`);
    }
  } finally {
    releaseWholeDatabase();
  }
});

function makeAccount(columns: Record<string, string> = {}): { account: string; person: string; family: string } {
  const family = psql(`INSERT INTO families (name, join_code) VALUES ('claude-pay-days', 'PD' || upper(substr(md5(random()::text), 1, 8))) RETURNING id;`);
  families.push(family);
  psql(`INSERT INTO settings (family_id, key, value) VALUES ('${family}', 'timezone', '"Pacific/Auckland"');`);
  const person = psql(`INSERT INTO people (family_id, name, color, is_child) VALUES ('${family}', 'Mira', '#123456', true) RETURNING id;`);
  const all = { family_id: `'${family}'`, person_id: `'${person}'`, weekly_allowance_cents: "500", ...columns };
  const account = psql(`INSERT INTO pocket_money_accounts (${Object.keys(all).join(", ")}) VALUES (${Object.values(all).join(", ")}) RETURNING id;`);
  return { account, person, family };
}
const pay = (account: string, last: string, due: string) =>
  `SELECT coalesce(pay_pocket_money_allowance_for('${account}', 500, 'Weekly allowance', ${last}, '${due}')->>'error', 'paid');`;
const col = (account: string, sql: string) => psql(`SELECT ${sql} FROM pocket_money_accounts WHERE id = '${account}';`);
const lastAt = (account: string) => `(SELECT last_allowance_at FROM pocket_money_accounts WHERE id = '${account}')`;

test("a pay day is paid once: again, for an earlier day, or by a run that read an old state", () => {
  const { account } = makeAccount();
  expect(psql(pay(account, "NULL", "2026-12-12"))).toBe("paid");
  expect(psql(pay(account, "NULL", "2026-12-12"))).toBe("already_paid");
  // Even a run that read the newest state cannot pay that day, or one before it.
  expect(psql(pay(account, lastAt(account), "2026-12-12"))).toBe("already_paid");
  expect(psql(pay(account, lastAt(account), "2026-12-05"))).toBe("already_paid");
  expect(col(account, "balance_cents || ' ' || last_allowance_due")).toBe("500 2026-12-12");
  expect(psql(pay(account, lastAt(account), "2026-12-19"))).toBe("paid");
  expect(psql(`SELECT count(*) || ' ' || sum(amount_cents) FROM pocket_money_transactions WHERE account_id = '${account}';`)).toBe("2 1000");
});

test("eight runs at the same moment pay once", async () => {
  const { account } = makeAccount();
  const answers = await Promise.all(Array.from({ length: 8 }, () => psqlAsync(pay(account, "NULL", "2026-12-12"))));
  expect(answers.filter((a) => a === "paid")).toHaveLength(1);
  expect(col(account, "balance_cents")).toBe("500");
});

test("a booking that fails leaves the pay day unpaid, so the retry pays", () => {
  const { account } = makeAccount();
  expect(() => psql(`SELECT pay_pocket_money_allowance_for('${account}', 0, 'x', NULL, '2026-12-12');`)).toThrow();
  expect(col(account, "balance_cents || ' ' || coalesce(last_allowance_due::text, '-')")).toBe("0 -");
  expect(psql(pay(account, "NULL", "2026-12-12"))).toBe("paid");
});

test("the call an older build makes also remembers its day", () => {
  const { account } = makeAccount();
  psql(`SELECT pay_pocket_money_allowance('${account}', 500, 'Weekly allowance', NULL);`);
  expect(col(account, "last_allowance_due = (now() AT TIME ZONE 'UTC')::date")).toBe("t");
  expect(col(account, "balance_cents")).toBe("500");
});

test("an older build cannot pay a monthly allowance by its weekly interval; the pay day stays open", () => {
  // As Settings stores "every month": the interval keeps its earlier value.
  const { account } = makeAccount({
    allowance_interval_days: "7", allowance_month_day: "1",
    last_allowance_at: "now() - interval '7 days'", last_allowance_due: "current_date - 7",
  });
  const before = col(account, "last_allowance_at || ' ' || last_allowance_due");
  const older = () => psql(`SELECT coalesce(pay_pocket_money_allowance('${account}', 500, 'Weekly allowance', ${lastAt(account)})->>'error', 'paid');`);
  expect(older()).toBe("already_paid");
  expect(col(account, "balance_cents")).toBe("0");
  expect(col(account, "last_allowance_at || ' ' || last_allowance_due")).toBe(before);
  // Back on this build the open pay day is paid.
  expect(psql(`SELECT coalesce(pay_pocket_money_allowance_for('${account}', 500, 'Monthly allowance', ${lastAt(account)}, current_date)->>'error', 'paid');`)).toBe("paid");
  // The same account set to every seven days: the older call pays again.
  psql(`UPDATE pocket_money_accounts SET allowance_month_day = NULL, last_allowance_due = current_date - 7 WHERE id = '${account}';`);
  expect(older()).toBe("paid");
  expect(col(account, "balance_cents")).toBe("1000");
});

test("allowance_since moves with the schedule, not with the amount, and on a restore", () => {
  const { account, person, family } = makeAccount();
  const old = () => psql(`UPDATE pocket_money_accounts SET allowance_since = '2026-01-01' WHERE id = '${account}';`);
  const since = () => col(account, `CASE WHEN allowance_since = family_today('${family}') THEN 'today' ELSE allowance_since::text END`);
  expect(since()).toBe("today");
  for (const change of ["allowance_day_of_week = 3", "allowance_interval_days = 14", "allowance_month_day = 31"]) {
    old();
    psql(`UPDATE pocket_money_accounts SET ${change} WHERE id = '${account}';`);
    expect(since(), change).toBe("today");
  }
  old();
  psql(`UPDATE pocket_money_accounts SET weekly_allowance_cents = 700, balance_cents = 5 WHERE id = '${account}';`);
  expect(since()).toBe("2026-01-01");
  psql(`UPDATE pocket_money_accounts SET weekly_allowance_cents = 0 WHERE id = '${account}';`);
  psql(`UPDATE pocket_money_accounts SET weekly_allowance_cents = 700 WHERE id = '${account}';`);
  expect(since()).toBe("today");
  old();
  psql(`UPDATE people SET deleted_at = now() WHERE id = '${person}';`);
  expect(since()).toBe("2026-01-01");
  psql(`UPDATE people SET deleted_at = NULL WHERE id = '${person}';`);
  expect(since()).toBe("today");
});

test("accounts from before get the UTC day they were paid on; a second run changes nothing", () => {
  const { account } = makeAccount({ last_allowance_at: "'2026-12-05T00:05:00Z'" });
  applyMigration();
  expect(col(account, "last_allowance_due")).toBe("2026-12-05");
  psql(`UPDATE pocket_money_accounts SET last_allowance_due = '2026-12-12', allowance_since = '2026-01-01' WHERE id = '${account}';`);
  applyMigration();
  expect(col(account, "last_allowance_due || ' ' || allowance_since")).toBe("2026-12-12 2026-01-01");
});

test("a day of the month is 1 to 31, and only the server books", () => {
  const { account } = makeAccount();
  expect(() => psql(`UPDATE pocket_money_accounts SET allowance_month_day = 32 WHERE id = '${account}';`)).toThrow();
  expect(psql(`SELECT string_agg(r, ',') FROM unnest(ARRAY['anon','authenticated','service_role']) r
    WHERE has_function_privilege(r, 'pay_pocket_money_allowance_for(uuid, integer, text, timestamptz, date)', 'EXECUTE');`)).toBe("service_role");
});
