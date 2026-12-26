import { test, expect } from "@playwright/test";
import { execFileSync } from "child_process";
import {
  acquireWholeDatabase,
  releaseWholeDatabase,
  dbContainer,
  SKIP_WITHOUT_DATABASE,
} from "./whole-database";
import { isRecurringTaskDue } from "../src/lib/todo-recurrence";

/**
 * migrations/117_todo_plain_tick.sql against a real database. A weekly chore
 * worth points could be ticked every day and paid each time. Now any tick
 * counts as done, and a tick pays only when a full period has passed since
 * the task's last PAID tick -- a week, for a weekly one -- measured from the
 * awards, which the browser cannot write, and on the family's today, never a
 * day a screen sent. Tasks that take turns or track, and one-offs, are as
 * before. A family that ticks whenever the list says the task is due is paid
 * each time; that is checked case by case against lib/todo-recurrence.ts.
 * Ticks and edits run as a screen does: the browser's role, with its family
 * claim.
 */

function psql(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-v", "ON_ERROR_STOP=1"],
    { encoding: "utf8", input: sql },
  ).trim();
}

/**
 * Applied before every test, inside the lock: 083 too, whose record_todo_points
 * pays these ticks, 129, which replaces 117's functions for a take-back, and 133, which pays per due day -- todo-turns-db.spec.ts re-applies 066's older one. Both
 * idempotent; a stack applies them at boot, in name order.
 */
function applyMigration(): void {
  for (const file of ["083_todo_done_by.sql", "117_todo_plain_tick.sql", "129_todo_plain_take_back.sql", "133_todo_points_per_due_day.sql"]) {
    execFileSync("bash", ["-c",
      `docker exec -i ${dbContainer()} psql -U postgres -d postgres -q -v ON_ERROR_STOP=1 < webapp/docker/migrations/${file}`],
      { cwd: process.cwd().replace(/\/webapp$/, ""), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  }
}

test.skip(SKIP_WITHOUT_DATABASE, "no database container reachable, and no FAMILY_CODE promising a stack");
test.beforeEach(async () => {
  await acquireWholeDatabase();
  applyMigration();
});
test.afterEach(releaseWholeDatabase);

const families: string[] = [];
interface Family { id: string; mira: string; jonas: string }

function makeFamily(): Family {
  const id = psql(`INSERT INTO families (name, join_code) VALUES ('plain-tick-test', 'PT' || upper(substr(md5(random()::text), 1, 8))) RETURNING id;`);
  families.push(id);
  psql(`INSERT INTO settings (family_id, key, value) VALUES ('${id}', 'timezone', '"UTC"');`);
  const person = (name: string) =>
    psql(`INSERT INTO people (family_id, name, color, is_child) VALUES ('${id}', '${name}', '#123456', true) RETURNING id;`);
  return { id, mira: person("Mira"), jonas: person("Jonas") };
}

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

/** The statement as a screen's token runs it: the browser role and its family claim. */
function asScreen(family: string, sql: string): { ok: boolean; out: string } {
  try {
    const out = psql(`BEGIN;
      SELECT set_config('request.jwt.claims', '{"family_id":"${family}","role":"authenticated"}', true) IS NULL;
      SET LOCAL ROLE authenticated;
      ${sql}
      COMMIT;`);
    return { ok: true, out };
  } catch (e) {
    return { ok: false, out: String((e as { stderr?: string }).stderr ?? e) };
  }
}

/** A tick as the task page sends it, from a screen: now, and the day. */
function tick(todo: string): void {
  const family = psql(`SELECT family_id FROM todos WHERE id = '${todo}';`);
  const write = asScreen(family, `UPDATE todos SET last_completed = now(), last_completed_day = (now() AT TIME ZONE 'UTC')::date WHERE id = '${todo}';`);
  if (!write.ok) throw new Error(write.out);
}

/**
 * A day goes by: everything the task remembers moves a day back, as the
 * system (todo-turns-db.spec.ts's passDays) -- the awards' keys with it. The
 * points trigger takes the moved day for a tick and pays it; that award, made
 * in this transaction, is not one.
 */
function passDay(todo: string): void {
  psql(`BEGIN; SELECT set_config('kinboard.todo_system', 'on', true);
    UPDATE todos SET last_completed = last_completed - INTERVAL '1 day', last_completed_day = last_completed_day - 1,
           created_at = created_at - INTERVAL '1 day' WHERE id = '${todo}';
    DELETE FROM todo_point_awards WHERE todo_id = '${todo}' AND created_at = now();
    UPDATE todo_point_awards SET due_day = due_day - 1 WHERE todo_id = '${todo}';
    UPDATE todo_point_awards SET completion_key = 'moving:' || (completion_key::date - 1)::text
     WHERE todo_id = '${todo}' AND completion_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';
    UPDATE todo_point_awards SET completion_key = substr(completion_key, 8) WHERE todo_id = '${todo}' AND completion_key LIKE 'moving:%';
    COMMIT;`);
}

/** The days awarded, as days before today (0 = today), oldest first. */
const awardedDaysAgo = (todo: string) =>
  psql(`SELECT coalesce(string_agg(((now() AT TIME ZONE 'UTC')::date - completion_key::date)::text, ',' ORDER BY completion_key), '')
          FROM todo_point_awards WHERE todo_id = '${todo}';`);
const awards = (todo: string) => Number(psql(`SELECT count(*) FROM todo_point_awards WHERE todo_id = '${todo}';`));

/** Days before today (0 = today) of the ticks the task log holds, oldest first. */
const loggedDaysAgo = (todo: string) =>
  psql(`SELECT count(*) FROM todo_events WHERE todo_id = '${todo}' AND kind = 'completed';`);
const lastDoneDaysAgo = (todo: string) =>
  psql(`SELECT (now() AT TIME ZONE 'UTC')::date - last_completed_day FROM todos WHERE id = '${todo}';`);

/** Ticks on the given days of a run of `days` days (day 0 first); returns the paid days, as days of the run. */
function run(todo: string, days: number, tickOn: (day: number) => boolean): number[] {
  for (let day = 0; day < days; day++) {
    if (day > 0) passDay(todo);
    if (tickOn(day)) tick(todo);
  }
  const ago = awardedDaysAgo(todo);
  return ago === "" ? [] : ago.split(",").map((d) => days - 1 - Number(d));
}

const weekly = (f: Family, title = "Hoover") =>
  psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', '${title}', 'weekly', '${f.mira}', 5) RETURNING id;`);

test("a weekly chore ticked every day for three weeks: every tick counts, days 0, 7 and 14 pay", () => {
  const f = makeFamily();
  const todo = weekly(f);
  expect(run(todo, 21, () => true)).toEqual([0, 7, 14]);
  // Each tick is done and logged; the last was today.
  expect(lastDoneDaysAgo(todo)).toBe("0");
  expect(loggedDaysAgo(todo)).toBe("21");
});

test("an early tick counts as done and pays nothing; the next pay is a week after the last one", () => {
  const f = makeFamily();
  // Paid day 0; early on 3; a week since the pay on 7: paid; 10 and 13 under a week since 7; 14 paid.
  expect(run(weekly(f, "A"), 15, (d) => [0, 3, 7, 10, 13, 14].includes(d))).toEqual([0, 7, 14]);
  // Paid day 0, early on 6 (the list then says due on 13), nothing between: 13 pays.
  expect(run(weekly(f, "B"), 14, (d) => [0, 6, 13].includes(d))).toEqual([0, 13]);
  // Paid day 0, early on 6, again on 7: 7 pays (a week since 0), 13 does not.
  expect(run(weekly(f, "C"), 14, (d) => [0, 6, 7, 13].includes(d))).toEqual([0, 7]);
});

test("an early tick is accepted, on the family's today, and logged", () => {
  const f = makeFamily();
  const todo = weekly(f);
  tick(todo);
  passDay(todo);
  passDay(todo);
  tick(todo);
  expect(lastDoneDaysAgo(todo)).toBe("0");
  expect(loggedDaysAgo(todo)).toBe("2");
  expect(awardedDaysAgo(todo)).toBe("2");
});

test("a daily chore ticked twice in a day pays once that day, and again the next", () => {
  const f = makeFamily();
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', 'Cat', 'daily', '${f.mira}', 2) RETURNING id;`);
  tick(todo);
  tick(todo);
  expect(awards(todo)).toBe(1);
  passDay(todo);
  tick(todo);
  tick(todo);
  expect(awardedDaysAgo(todo)).toBe("1,0");
});

test("an early tick records who did it, and pays nobody", () => {
  const f = makeFamily();
  const todo = weekly(f, "Bins");
  const by = (who: string) => asScreen(f.id, `UPDATE todos SET last_completed = now(), done_by = '${who}' WHERE id = '${todo}';`);
  expect(by(f.jonas).ok).toBe(true);
  passDay(todo);
  expect(by(f.mira).ok).toBe(true);
  expect(psql(`SELECT (SELECT name FROM people WHERE id = last_completed_by) FROM todos WHERE id = '${todo}';`)).toBe("Mira");
  expect(psql(`SELECT string_agg((SELECT name FROM people WHERE id = person_id), ',') FROM todo_point_awards WHERE todo_id = '${todo}';`)).toBe("Jonas");
});

test("picked weekdays: after a paid tick, a tick before the next picked day counts and pays nothing", () => {
  const f = makeFamily();
  const code = (offset: number) =>
    psql(`SELECT (ARRAY['SU','MO','TU','WE','TH','FR','SA'])[extract(dow FROM (now() AT TIME ZONE 'UTC')::date + ${offset})::int + 1];`);
  // Only the weekday three days from now. Never paid: the first tick pays.
  const later = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', 'Piano', 'days:${code(3)}', '${f.mira}', 4) RETURNING id;`);
  tick(later);
  passDay(later);
  tick(later); // no picked day since yesterday's pay
  expect(lastDoneDaysAgo(later)).toBe("0");
  expect(awardedDaysAgo(later)).toBe("1");
  // Today's weekday: paid once today, however often ticked. (A later week's
  // day pays again: "the pay rule, case by case".)
  const today = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', 'Swim', 'days:${code(0)}', '${f.mira}', 4) RETURNING id;`);
  tick(today);
  tick(today);
  expect(awardedDaysAgo(today)).toBe("0");
});

test("moving a plain task's last tick back, or clearing it, opens no window", () => {
  const f = makeFamily();
  const todo = weekly(f);
  tick(todo); // paid
  passDay(todo);
  tick(todo); // early, unpaid
  for (const write of ["last_completed = NULL", "last_completed = now() - INTERVAL '30 days'"]) {
    expect(asScreen(f.id, `UPDATE todos SET ${write} WHERE id = '${todo}';`), write).toMatchObject({ ok: true });
    expect(awardedDaysAgo(todo), write).toBe("1");
  }
  tick(todo);
  expect(awardedDaysAgo(todo)).toBe("1");
});

test("a write that is not a tick cannot move the day a tick is paid for", () => {
  const f = makeFamily();
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', 'Plants', 'weekly', '${f.mira}', 3) RETURNING id;`);
  tick(todo);
  psql(`UPDATE todos SET last_completed_day = last_completed_day + 1 WHERE id = '${todo}';`);
  psql(`UPDATE todos SET last_completed_day = last_completed_day + 2, title = 'Water the plants' WHERE id = '${todo}';`);
  expect(awards(todo)).toBe(1);
  expect(psql(`SELECT (now() AT TIME ZONE 'UTC')::date - last_completed_day FROM todos WHERE id = '${todo}';`)).toBe("0");
});

test("a tick keeps the family's day, whatever day the screen sent", () => {
  const f = makeFamily();
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', 'Bed', 'daily', '${f.mira}', 1) RETURNING id;`);
  psql(`UPDATE todos SET last_completed = now(), last_completed_day = (now() AT TIME ZONE 'UTC')::date + 5 WHERE id = '${todo}';`);
  expect(awardedDaysAgo(todo)).toBe("0");
});

test("taking turns and tracked tasks are as before: a second tick changes nothing, an un-tick takes the points back once", () => {
  const f = makeFamily();
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, rotation_person_ids, track_completion, points)
    VALUES ('${f.id}', 'Dishes', 'daily', ARRAY['${f.mira}', '${f.jonas}']::uuid[], true, 3) RETURNING id;`);
  tick(todo);
  tick(todo);
  expect(awards(todo)).toBe(1);
  psql(`UPDATE todos SET last_completed = NULL WHERE id = '${todo}';`);
  expect(awards(todo)).toBe(0);
  psql(`UPDATE todos SET last_completed = NULL WHERE id = '${todo}';`);
  expect(awards(todo)).toBe(0);
  tick(todo);
  expect(awards(todo)).toBe(1);
});

test("a one-off is as before: ticked pays, un-ticked takes it back, once each", () => {
  const f = makeFamily();
  const todo = psql(`INSERT INTO todos (family_id, title, person_id, points) VALUES ('${f.id}', 'Room', '${f.mira}', 6) RETURNING id;`);
  psql(`UPDATE todos SET completed = true WHERE id = '${todo}';`);
  psql(`UPDATE todos SET completed = true WHERE id = '${todo}';`);
  expect(awards(todo)).toBe(1);
  psql(`UPDATE todos SET completed = false WHERE id = '${todo}';`);
  psql(`UPDATE todos SET completed = false WHERE id = '${todo}';`);
  expect(awards(todo)).toBe(0);
});

test("a screen's ticks, as the browser's role, pay once", () => {
  const f = makeFamily();
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', 'Hoover', 'weekly', '${f.mira}', 5) RETURNING id;`);
  const screenTick = () => asScreen(f.id, `UPDATE todos SET last_completed = now(), last_completed_day = (now() AT TIME ZONE 'UTC')::date WHERE id = '${todo}';`);
  expect(screenTick()).toMatchObject({ ok: true });
  expect(screenTick()).toMatchObject({ ok: true });
  expect(awardedDaysAgo(todo)).toBe("0");
  // The helper that reads awards is the server's, not the browser's.
  expect(asScreen(f.id, `SELECT public.todo_last_award_day('${todo}');`).ok).toBe(false);
});

test("a tick in the same write as a change to how the task repeats is refused", () => {
  const f = makeFamily();
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', 'Hoover', 'weekly', '${f.mira}', 5) RETURNING id;`);
  tick(todo);
  for (const change of [
    "recurrence = 'daily'",
    "track_completion = true",
    `rotation_person_ids = ARRAY['${f.mira}', '${f.jonas}']::uuid[]`,
    "due_date = (now() AT TIME ZONE 'UTC')::date",
    "created_at = now() - INTERVAL '3 days'",
  ]) {
    const write = asScreen(f.id, `UPDATE todos SET ${change}, last_completed = now() + INTERVAL '1 second',
      last_completed_day = (now() AT TIME ZONE 'UTC')::date + 3 WHERE id = '${todo}';`);
    expect(write.ok, change).toBe(false);
    expect(write.out, change).toMatch(/a tick cannot change how the task repeats/);
  }
  expect(awardedDaysAgo(todo)).toBe("0");
});

test("switching the repetition away and back, or sending an old time, does not open the window again", () => {
  const f = makeFamily();
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', 'Hoover', 'weekly', '${f.mira}', 5) RETURNING id;`);
  tick(todo);
  passDay(todo);
  // Each its own write, as the browser's role may send them.
  for (const write of [
    "recurrence = 'daily'",
    "last_completed_day = '2000-01-01'",
    "recurrence = 'weekly'",
    // A time is a tick (129), for today, whatever it says: paid yesterday,
    // weekly, so it pays nothing.
    "last_completed = '2000-01-01T00:00:00Z'",
  ]) {
    expect(asScreen(f.id, `UPDATE todos SET ${write} WHERE id = '${todo}';`), write).toMatchObject({ ok: true });
  }
  tick(todo);
  // Paid yesterday, weekly: not again until six more days have passed.
  expect(awardedDaysAgo(todo)).toBe("1");
  for (let day = 2; day <= 7; day++) {
    passDay(todo);
    tick(todo);
  }
  expect(awardedDaysAgo(todo)).toBe("7,0");
});

test("a screen cannot move the day of a task that takes turns, either, without a tick", () => {
  const f = makeFamily();
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, rotation_person_ids, track_completion, points)
    VALUES ('${f.id}', 'Dishes', 'daily', ARRAY['${f.mira}', '${f.jonas}']::uuid[], true, 3) RETURNING id;`);
  tick(todo);
  expect(asScreen(f.id, `UPDATE todos SET last_completed_day = last_completed_day + 1 WHERE id = '${todo}';`)).toMatchObject({ ok: true });
  expect(psql(`SELECT (now() AT TIME ZONE 'UTC')::date - last_completed_day FROM todos WHERE id = '${todo}';`)).toBe("0");
  expect(awardedDaysAgo(todo)).toBe("0");
});

test("a write that sends an earlier time with a day still to come is a second tick: today stays done and paid, never that day", () => {
  const f = makeFamily();
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', 'Bed', 'daily', '${f.mira}', 1) RETURNING id;`);
  tick(todo); // paid today
  // Only a null takes a tick back (129); a time is a tick, and one not later
  // than today's is a second one. The day sent is never believed.
  const forged = asScreen(f.id, `UPDATE todos SET last_completed = now() - INTERVAL '30 days',
    last_completed_day = (now() AT TIME ZONE 'UTC')::date + 3 WHERE id = '${todo}';`);
  expect(forged).toMatchObject({ ok: true });
  expect(awardedDaysAgo(todo)).toBe("0");
  expect(lastDoneDaysAgo(todo)).toBe("0");
  // A real tick the next day, sent with a day still to come, is for today.
  passDay(todo);
  expect(asScreen(f.id, `UPDATE todos SET last_completed = now(), last_completed_day = (now() AT TIME ZONE 'UTC')::date + 5 WHERE id = '${todo}';`))
    .toMatchObject({ ok: true });
  expect(awardedDaysAgo(todo)).toBe("1,0");
  expect(lastDoneDaysAgo(todo)).toBe("0");
});

test("moving a monthly task's due date to today does not pay a second tick in the month", () => {
  const f = makeFamily();
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points, due_date)
    VALUES ('${f.id}', 'Car', 'monthly', '${f.mira}', 8, (now() AT TIME ZONE 'UTC')::date - 10) RETURNING id;`);
  tick(todo);
  passDay(todo); // paid yesterday
  expect(asScreen(f.id, `UPDATE todos SET due_date = (now() AT TIME ZONE 'UTC')::date WHERE id = '${todo}';`)).toMatchObject({ ok: true });
  tick(todo);
  expect(awardedDaysAgo(todo)).toBe("1");
  expect(lastDoneDaysAgo(todo)).toBe("0");
});

test("writing the day a task was made does not pay a second tick in the month", () => {
  const f = makeFamily();
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', 'Car', 'monthly', '${f.mira}', 8) RETURNING id;`);
  tick(todo);
  passDay(todo); // paid yesterday
  expect(asScreen(f.id, `UPDATE todos SET created_at = now() WHERE id = '${todo}';`)).toMatchObject({ ok: true });
  tick(todo);
  expect(awardedDaysAgo(todo)).toBe("1");
});

test("picked weekdays changed after a paid tick: never two the same day; the new days count from the last pay", () => {
  const f = makeFamily();
  const code = psql(`SELECT (ARRAY['SU','MO','TU','WE','TH','FR','SA'])[extract(dow FROM (now() AT TIME ZONE 'UTC')::date)::int + 1];`);
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', 'Piano', 'days:${code}', '${f.mira}', 4) RETURNING id;`);
  tick(todo);
  expect(asScreen(f.id, `UPDATE todos SET recurrence = 'days:MO,TU,WE,TH,FR,SA,SU' WHERE id = '${todo}';`)).toMatchObject({ ok: true });
  tick(todo);
  expect(awardedDaysAgo(todo)).toBe("0");
  passDay(todo);
  tick(todo);
  expect(awardedDaysAgo(todo)).toBe("1,0");
});

test("the pay rule, case by case", () => {
  // [repetition, last paid, awards for due days of this Monday-to-Sunday week, today, pays]. 2027-01-04 is a Monday.
  const table: [string, string | null, number, string, boolean][] = [
    ["weekly", null, 0, "2027-01-04", true],
    ["weekly", "2027-01-04", 0, "2027-01-04", false],
    ["weekly", "2027-01-04", 0, "2027-01-10", false],
    ["weekly", "2027-01-04", 0, "2027-01-11", true],
    ["daily", "2027-01-04", 0, "2027-01-04", false],
    ["daily", "2027-01-04", 0, "2027-01-05", true],
    ["biweekly", "2027-01-04", 0, "2027-01-17", false],
    ["biweekly", "2027-01-04", 0, "2027-01-18", true],
    ["monthly", "2027-01-15", 0, "2027-02-14", false],
    ["monthly", "2027-01-15", 0, "2027-02-15", true],
    ["monthly", "2027-01-31", 0, "2027-02-27", false],
    ["monthly", "2027-01-31", 0, "2027-02-28", true],
    ["monthly", "2027-02-28", 0, "2027-03-27", false],
    ["monthly", "2027-02-28", 0, "2027-03-28", true],
    ["monthly", "2028-01-31", 0, "2028-02-29", true],
    ["monthly", "2027-12-31", 0, "2028-01-30", false],
    ["monthly", "2027-12-31", 0, "2028-01-31", true],
    ["days:MO", "2027-01-04", 1, "2027-01-10", false],
    ["days:MO", "2027-01-04", 0, "2027-01-11", true],
    ["days:MO", "2027-01-04", 0, "2027-01-13", true],
    ["days:MO,WE", "2027-01-04", 1, "2027-01-05", false],
    ["days:MO,WE", "2027-01-04", 1, "2027-01-06", true],
    ["days:MO,WE", "2027-01-06", 2, "2027-01-08", false],
    // Days changed after a Monday pay (one paid this week).
    ["days:MO,TU,WE,TH,FR,SA,SU", "2027-01-04", 1, "2027-01-05", true],
    ["days:TU", "2027-01-04", 1, "2027-01-05", false],
    ["days:SU", "2027-01-04", 1, "2027-01-05", false],
    ["days:SU", "2027-01-04", 1, "2027-01-10", false],
    ["days:SU", "2027-01-04", 0, "2027-01-11", true],
    // A Sunday chore done a day late, on Monday: that pay was for the week
    // before (133), so none is counted for this one yet.
    ["days:SU", "2027-01-11", 0, "2027-01-17", true],
    ["days:SU", "2027-01-11", 1, "2027-01-17", false],
    ["days:SU", "2027-01-11", 0, "2027-01-18", true],
    ["days:", null, 0, "2027-01-04", true],
    ["days:", "2027-01-04", 0, "2027-01-20", false],
    ["yearly", null, 0, "2027-01-04", true],
    ["yearly", "2027-01-04", 0, "2028-01-04", false],
    ["once", null, 0, "2027-01-04", false],
  ];
  const rows = table.map(([r, l, w, t]) => `('${r}', ${l ? `'${l}'::date` : "NULL::date"}, ${w}, '${t}'::date)`);
  const got = psql(`SELECT string_agg(public.todo_plain_pays(r, l, w, t)::text, ',' ORDER BY n)
    FROM (SELECT row_number() OVER () AS n, * FROM (VALUES ${rows.join(",")}) AS v(r, l, w, t)) x;`).split(",");
  expect(table.filter((row, i) => (got[i] === "true") !== row[4])).toEqual([]);
});

test("a family that ticks whenever the list says due is paid for each of those ticks", () => {
  // [repetition, last done and paid, made, due date, today]
  const cases: [string, string, string, string | null, string][] = [];
  const days = ["2027-01-28", "2027-01-31", "2027-02-01", "2027-02-27", "2027-02-28", "2027-03-01", "2027-03-30", "2027-03-31",
    "2028-02-28", "2028-02-29", "2028-03-29", "2026-12-24", "2026-12-31"];
  for (const recurrence of ["daily", "weekly", "biweekly", "monthly", "days:MO,WE,FR", "days:SA", "days:", "yearly"]) {
    for (const last of ["2026-12-24", "2026-12-31", "2027-01-31", "2027-02-28", "2028-01-29", "2028-01-31"]) {
      for (const [made, due] of [["2026-01-31", null], ["2026-06-15", "2026-11-30"], ["2026-12-24", null], ["2026-03-28", null]] as const) {
        for (const today of days) {
          if (today < last || last < made) continue;
          cases.push([recurrence, last, made, due, today]);
        }
      }
    }
  }
  const rows = cases.map(([r, l, , , t]) => `('${r}', '${l}'::date, '${t}'::date)`);
  const pays = psql(`SELECT string_agg(public.todo_plain_pays(r, l, 0, t)::text, ',' ORDER BY n)
    FROM (SELECT row_number() OVER () AS n, * FROM (VALUES ${rows.join(",")}) AS v(r, l, t)) x;`).split(",");
  const noon = (day: string) => new Date(`${day}T12:00:00Z`);
  const disagree = cases.filter(([recurrence, last, made, due, today], i) => {
    const listDue = isRecurringTaskDue(
      { recurrence, last_completed: noon(last).toISOString(), created_at: noon(made).toISOString(), due_date: due },
      noon(today),
      "UTC",
    );
    const paid = pays[i] === "true";
    if (recurrence !== "monthly") return paid !== listDue;
    // Monthly: the pay counts a month from the last pay's day of the month,
    // the list from the task's date. Last paid on that date, the two are the
    // same rule; on the last day of a month too short for the date (paid 28
    // February for the 31st), every tick the list calls due pays. Last paid
    // on another day -- a first tick, or a late one -- the next pay is a
    // month after that pay, which the list does not know.
    const dateDay = noon(due ?? made).getUTCDate();
    const lastDate = noon(last);
    const lastDay = lastDate.getUTCDate();
    const monthEnd = new Date(Date.UTC(lastDate.getUTCFullYear(), lastDate.getUTCMonth() + 1, 0)).getUTCDate();
    if (lastDay === dateDay) return paid !== listDue;
    if (lastDay === monthEnd && dateDay > monthEnd) return listDue && !paid;
    return false;
  });
  expect(disagree).toEqual([]);
  expect(cases.length).toBeGreaterThan(1000);
});

// migrations/133_todo_points_per_due_day.sql: an award remembers the due day it
// is for, so a late tick does not use up the next one.

/**
 * The ticks that pay, of a run of ticks on fixed dates: the trigger's own
 * functions, called as record_todo_points calls them, over awards held in
 * arrays. "2027-01-11>2027-01-10" is a tick on the 11th paid for the 10th.
 */
function paidTicks(runs: { recurrence: string; anchor: string; ticks: string[] }[]): string[] {
  const values = runs.map((r, i) => `(${i}, '${r.recurrence}', '${r.anchor}'::date, ARRAY[${r.ticks.map((d) => `'${d}'`).join(",")}]::date[])`);
  return psql(`
    CREATE FUNCTION pg_temp.paid_ticks(r TEXT, anchor DATE, ticks DATE[]) RETURNS TEXT LANGUAGE plpgsql AS $$
    DECLARE t DATE; d DATE; w INTEGER; keys DATE[] := '{}'; dues DATE[] := '{}'; line TEXT := '';
    BEGIN
      FOREACH t IN ARRAY ticks LOOP
        d := public.todo_plain_due_day(r, anchor, t);
        SELECT count(*) INTO w FROM unnest(dues) x WHERE date_trunc('week', x) = date_trunc('week', coalesce(d, t));
        d := public.todo_plain_settles(r, d, keys[cardinality(keys)], dues[cardinality(dues)], w, t);
        IF d IS NOT NULL THEN keys := keys || t; dues := dues || d; line := line || ' ' || t || '>' || d; END IF;
      END LOOP;
      RETURN trim(line);
    END $$;
    SELECT pg_temp.paid_ticks(r, a, t) FROM (VALUES ${values.join(",")}) AS v(n, r, a, t) ORDER BY n;`).split("\n");
}

test("a late tick settles the due day it was late for, not the next one", () => {
  // 2027-01-10 is a Sunday.
  expect(paidTicks([
    // Sunday's chore on Monday, then on time.
    { recurrence: "days:SU", anchor: "2027-01-01", ticks: ["2027-01-03", "2027-01-11", "2027-01-17", "2027-01-24"] },
    // Late two weeks running, and ticked twice for one Sunday.
    { recurrence: "days:SU", anchor: "2027-01-01", ticks: ["2027-01-11", "2027-01-13", "2027-01-18", "2027-01-20", "2027-01-24"] },
    // Monday and Thursday; Thursday's done on Friday, Monday's on Tuesday.
    { recurrence: "days:MO,TH", anchor: "2027-01-01", ticks: ["2027-01-04", "2027-01-08", "2027-01-12", "2027-01-14"] },
    // Due on the 1st, done on the 5th, then on time.
    { recurrence: "monthly", anchor: "2026-12-01", ticks: ["2027-01-05", "2027-02-01", "2027-03-01"] },
    // An early tick within the month pays nothing.
    { recurrence: "monthly", anchor: "2026-12-01", ticks: ["2027-01-05", "2027-01-20", "2027-02-01", "2027-02-02"] },
    { recurrence: "monthly", anchor: "2027-01-31", ticks: ["2027-02-02", "2027-02-28", "2027-03-31", "2027-04-30"] },
  ])).toEqual([
    "2027-01-03>2027-01-03 2027-01-11>2027-01-10 2027-01-17>2027-01-17 2027-01-24>2027-01-24",
    "2027-01-11>2027-01-10 2027-01-18>2027-01-17 2027-01-24>2027-01-24",
    "2027-01-04>2027-01-04 2027-01-08>2027-01-07 2027-01-12>2027-01-11 2027-01-14>2027-01-14",
    "2027-01-05>2027-01-01 2027-02-01>2027-02-01 2027-03-01>2027-03-01",
    "2027-01-05>2027-01-01 2027-02-01>2027-02-01",
    "2027-02-02>2027-01-31 2027-02-28>2027-02-28 2027-03-31>2027-03-31 2027-04-30>2027-04-30",
  ]);
});

test("two years of a child who is on time, late or very late: every tick the list called due pays, no due day twice", () => {
  const plus = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const runs: { recurrence: string; anchor: string; ticks: string[] }[] = [];
  let seed = 7;
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (const recurrence of ["daily", "weekly", "biweekly", "monthly", "days:SU", "days:MO,WE,FR", "days:SA,SU"]) {
    for (const anchor of ["2027-01-01", "2027-01-15", "2027-01-31"]) {
      for (const slack of [1, 3, 12]) {
        const ticks: string[] = [];
        let wait = random(slack);
        for (let day = anchor; day < "2029-01-01"; day = plus(day, 1)) {
          const last = ticks.at(-1);
          const due = isRecurringTaskDue(
            { recurrence, last_completed: last ? `${last}T12:00:00Z` : null, created_at: `${anchor}T12:00:00Z`, due_date: null },
            new Date(`${day}T12:00:00Z`), "UTC");
          if (!due || wait-- > 0) continue;
          ticks.push(day);
          wait = random(slack);
        }
        runs.push({ recurrence, anchor, ticks });
      }
    }
  }
  paidTicks(runs).forEach((line, i) => {
    const paid = line.split(" ").map((p) => p.split(">"));
    const { recurrence, anchor, ticks } = runs[i];
    expect(paid.map(([tick]) => tick), `${recurrence} from ${anchor}`).toEqual(ticks);
    expect(new Set(paid.map(([, due]) => due)).size).toBe(ticks.length);
  });
});

test("moving a monthly task's date about never pays twice within a month", () => {
  // The date moved to the day of every tick, every day for a year.
  const got = psql(`DO $$
    DECLARE last_paid DATE; last_due DATE; d DATE; t DATE; n INTEGER := 0;
    BEGIN
      FOR t IN SELECT generate_series('2027-01-05'::date, '2028-01-04'::date, '1 day')::date LOOP
        d := public.todo_plain_settles('monthly', public.todo_plain_due_day('monthly', t, t), last_paid, last_due, 0, t);
        IF d IS NOT NULL THEN last_paid := t; last_due := d; n := n + 1; END IF;
      END LOOP;
      PERFORM set_config('test.paid', n::text, false);
    END $$;
    SELECT current_setting('test.paid');`);
  expect(got).toBe("12");
});

test("a real tick stores the due day it was paid for; a late monthly one is followed by the next date", () => {
  const f = makeFamily();
  // Due four days ago; done today.
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points, due_date)
    VALUES ('${f.id}', 'Fishtank', 'monthly', '${f.mira}', 8, (now() AT TIME ZONE 'UTC')::date - 4) RETURNING id;`);
  const dueAgo = () => psql(`SELECT string_agg(((now() AT TIME ZONE 'UTC')::date - due_day)::text, ',' ORDER BY completion_key) FROM todo_point_awards WHERE todo_id = '${todo}';`);
  tick(todo);
  expect(dueAgo()).toBe("4");
  // The same history, shifted so that the next date is today: the award of a
  // late tick is less than a month old.
  psql(`BEGIN; SELECT set_config('kinboard.todo_system', 'on', true);
    UPDATE todos SET due_date = todo_month_day((now() AT TIME ZONE 'UTC')::date, -1),
           last_completed = now() - INTERVAL '20 days', last_completed_day = (now() AT TIME ZONE 'UTC')::date - 20 WHERE id = '${todo}';
    DELETE FROM todo_point_awards WHERE todo_id = '${todo}';
    INSERT INTO todo_point_awards (family_id, person_id, todo_id, completion_key, points, due_day)
    VALUES ('${f.id}', '${f.mira}', '${todo}', ((now() AT TIME ZONE 'UTC')::date - 20)::text, 8, todo_month_day((now() AT TIME ZONE 'UTC')::date, -1));
    COMMIT;`);
  tick(todo);
  expect(awardedDaysAgo(todo)).toBe("20,0");
  tick(todo);
  expect(awards(todo)).toBe(2);
  // Taken back and ticked again: paid once.
  psql(`UPDATE todos SET last_completed = NULL WHERE id = '${todo}';`);
  expect(awardedDaysAgo(todo)).toBe("20");
  tick(todo);
  expect(awardedDaysAgo(todo)).toBe("20,0");
});

test("awards from before get the due day they were for, and a second run changes nothing", () => {
  const f = makeFamily();
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', 'Bins', 'days:SU', '${f.mira}', 4) RETURNING id;`);
  const weekly1 = weekly(f);
  psql(`INSERT INTO todo_point_awards (family_id, person_id, todo_id, completion_key, points) VALUES
    ('${f.id}', '${f.mira}', '${todo}', '2026-01-05', 4), ('${f.id}', '${f.mira}', '${weekly1}', '2026-01-05', 5);`);
  applyMigration();
  const due = (id: string) => psql(`SELECT coalesce(due_day::text, '-') FROM todo_point_awards WHERE todo_id = '${id}';`);
  expect([due(todo), due(weekly1)]).toEqual(["2026-01-04", "-"]);
  // Monday's award counts for the week of its Sunday.
  expect(psql(`SELECT todo_week_awards('${todo}', '2026-01-04') || ',' || todo_week_awards('${todo}', '2026-01-11');`)).toBe("1,0");
  applyMigration();
  expect(due(todo)).toBe("2026-01-04");
  expect(asScreen(f.id, `SELECT public.todo_last_award_due('${todo}');`).ok).toBe(false);
});

// migrations/129_todo_plain_take_back.sql: a second tap on the task page takes
// back a plain repeating chore ticked today -- its points, its day, who did
// it, and the log line.

/**
 * An earlier tick, `daysAgo` days back, as the log and the awards hold it
 * (paid when `paid`). `stampedAhead`: the row holds the screen's time, that
 * many seconds ahead of the server's, which the log holds.
 */
function earlierTick(f: Family, todo: string, daysAgo: number, by: string, paid = true, stampedAhead = 0): void {
  psql(`BEGIN; SELECT set_config('kinboard.todo_system', 'on', true);
    UPDATE todos SET last_completed = now() - INTERVAL '${daysAgo} days' + INTERVAL '${stampedAhead} seconds',
           last_completed_day = (now() AT TIME ZONE 'UTC')::date - ${daysAgo}, last_completed_by = '${by}'
     WHERE id = '${todo}';
    DELETE FROM todo_point_awards WHERE todo_id = '${todo}' AND created_at = now();
    INSERT INTO todo_events (family_id, todo_id, kind, day, at, detail)
    VALUES ('${f.id}', '${todo}', 'completed', (now() AT TIME ZONE 'UTC')::date - ${daysAgo}, now() - INTERVAL '${daysAgo} days',
            jsonb_build_object('title', 'x', 'done_by', '${by}'));
    ${paid ? `INSERT INTO todo_point_awards (family_id, person_id, todo_id, completion_key, points)
    VALUES ('${f.id}', '${by}', '${todo}', ((now() AT TIME ZONE 'UTC')::date - ${daysAgo})::text, 5);` : ""}
    COMMIT;`);
}
const takeBack = (f: Family, todo: string) =>
  expect(asScreen(f.id, `UPDATE todos SET last_completed = NULL WHERE id = '${todo}';`).ok).toBe(true);
const tickBy = (f: Family, todo: string, who: string) =>
  expect(asScreen(f.id, `UPDATE todos SET last_completed = now(), done_by = '${who}' WHERE id = '${todo}';`).ok).toBe(true);
const state = (todo: string) =>
  psql(`SELECT coalesce(((now() AT TIME ZONE 'UTC')::date - last_completed_day)::text, '-') || ' ' ||
               coalesce((SELECT name FROM people WHERE id = last_completed_by), '-')
          FROM todos WHERE id = '${todo}';`);
const paidTo = (todo: string) =>
  psql(`SELECT coalesce(string_agg(((now() AT TIME ZONE 'UTC')::date - completion_key::date)::text || ':' ||
               (SELECT name FROM people WHERE id = person_id), ',' ORDER BY completion_key), '')
          FROM todo_point_awards WHERE todo_id = '${todo}';`);
const log = (todo: string) =>
  psql(`SELECT string_agg(kind, ',' ORDER BY at, id) FROM todo_events WHERE todo_id = '${todo}' AND kind IN ('completed', 'uncompleted');`);

/** The stored tick: done today?, who, awards, and the log -- all of it. */
const whole = (todo: string) =>
  `${state(todo)} | ${paidTo(todo)} | ${log(todo)} | ${psql(`SELECT last_completed IS NOT NULL FROM todos WHERE id = '${todo}';`)}`;

test("tick, take back, tick: the award goes and comes back once; the log says what happened", () => {
  const f = makeFamily();
  const todo = weekly(f);
  tick(todo);
  expect(awards(todo)).toBe(1);
  takeBack(f, todo);
  expect(awards(todo)).toBe(0);
  // Never done before: back to never done, so due again.
  expect(state(todo)).toBe("- -");
  expect(psql(`SELECT last_completed IS NULL FROM todos WHERE id = '${todo}';`)).toBe("t");
  tick(todo);
  expect(awardedDaysAgo(todo)).toBe("0");
  expect(log(todo)).toBe("completed,uncompleted,completed");
});

test("ticked for the wrong child and taken back: the right child is paid, once; the earlier doer comes back meanwhile", () => {
  const f = makeFamily();
  const todo = weekly(f);
  earlierTick(f, todo, 8, f.jonas);
  tickBy(f, todo, f.mira); // the wrong one
  expect(paidTo(todo)).toBe("8:Jonas,0:Mira");
  takeBack(f, todo);
  // Back to last week's tick, by Jonas, and Mira's points are gone.
  expect(state(todo)).toBe("8 Jonas");
  expect(paidTo(todo)).toBe("8:Jonas");
  tickBy(f, todo, f.jonas);
  expect(paidTo(todo)).toBe("8:Jonas,0:Jonas");
  expect(state(todo)).toBe("0 Jonas");
  // A second tick the same day pays nothing more.
  tickBy(f, todo, f.mira);
  expect(paidTo(todo)).toBe("8:Jonas,0:Jonas");
});

test("a take-back never goes back to a tick that was itself taken back", () => {
  const f = makeFamily();
  const todo = weekly(f);
  earlierTick(f, todo, 5, f.jonas, false);
  earlierTick(f, todo, 2, f.mira, false);
  // Two days ago's tick was taken back that day.
  psql(`INSERT INTO todo_events (family_id, todo_id, kind, day, at, detail)
        VALUES ('${f.id}', '${todo}', 'uncompleted', (now() AT TIME ZONE 'UTC')::date - 2, now() - INTERVAL '2 days' + INTERVAL '1 minute', '{}'::jsonb);`);
  tick(todo);
  takeBack(f, todo);
  expect(state(todo)).toBe("5 Jonas");
});

test("a take-back of today's tick leaves an earlier day's pay alone, and a move back from an earlier day takes nothing", () => {
  const f = makeFamily();
  const todo = weekly(f);
  earlierTick(f, todo, 3, f.mira);
  const before = whole(todo);
  // Ticked three days ago (paid): moving that back is not a take-back, and
  // changes nothing -- the tick, its day and who did it stay.
  expect(asScreen(f.id, `UPDATE todos SET last_completed = NULL WHERE id = '${todo}';`).ok).toBe(true);
  expect(paidTo(todo)).toBe("3:Mira");
  expect(whole(todo)).toBe(before);
  expect(psql(`SELECT last_completed IS NOT NULL FROM todos WHERE id = '${todo}';`)).toBe("t");
});

test("two screens racing: the tick that lands second carries the earlier time, and changes nothing", () => {
  const f = makeFamily();
  const todo = weekly(f);
  earlierTick(f, todo, 8, f.jonas);
  // Both screens showed it due; B stamped its tick a few seconds before A's
  // arrived, but its write lands after.
  expect(asScreen(f.id, `UPDATE todos SET last_completed = clock_timestamp(), done_by = '${f.mira}' WHERE id = '${todo}';`).ok).toBe(true);
  const afterA = whole(todo);
  expect(afterA).toBe("0 Mira | 8:Jonas,0:Mira | completed,completed | t");
  expect(asScreen(f.id, `UPDATE todos SET last_completed = clock_timestamp() - INTERVAL '5 seconds', done_by = '${f.jonas}' WHERE id = '${todo}';`).ok).toBe(true);
  expect(whole(todo)).toBe(afterA);
});

test("a tick after a panel whose clock runs fast: still done, one award, nothing taken back", () => {
  const f = makeFamily();
  const todo = weekly(f);
  expect(asScreen(f.id, `UPDATE todos SET last_completed = clock_timestamp() + INTERVAL '2 minutes', done_by = '${f.mira}' WHERE id = '${todo}';`).ok).toBe(true);
  const afterPanel = whole(todo);
  expect(afterPanel).toBe("0 Mira | 0:Mira | completed | t");
  // The server (HA, CalDAV) or a slower screen ticks with the real time.
  expect(asScreen(f.id, `UPDATE todos SET last_completed = clock_timestamp() WHERE id = '${todo}';`).ok).toBe(true);
  expect(whole(todo)).toBe(afterPanel);
  expect(awards(todo)).toBe(1);
});

test("a double tap that sends the same tick twice changes nothing the second time", () => {
  const f = makeFamily();
  const todo = weekly(f);
  const at = psql(`SELECT clock_timestamp();`);
  for (let i = 0; i < 2; i++) {
    expect(asScreen(f.id, `UPDATE todos SET last_completed = '${at}', done_by = '${f.mira}' WHERE id = '${todo}';`).ok).toBe(true);
  }
  expect(whole(todo)).toBe("0 Mira | 0:Mira | completed | t");
  // Ticks a moment apart: the second is a repeat tick, paid nothing more.
  tick(todo);
  tick(todo);
  expect(paidTo(todo)).toBe("0:Mira");
  expect(lastDoneDaysAgo(todo)).toBe("0");
});

test("a second, stale screen's take-back after the first one keeps the restored tick", () => {
  const f = makeFamily();
  const todo = weekly(f);
  earlierTick(f, todo, 8, f.jonas);
  tickBy(f, todo, f.mira);
  takeBack(f, todo); // screen A
  const restored = whole(todo);
  expect(restored).toBe("8 Jonas | 8:Jonas | completed,completed,uncompleted | t");
  takeBack(f, todo); // screen B, still showing "done today", sends nothing
  expect(whole(todo)).toBe(restored);
});

test("a stale screen's take-back after a fast clock stamped the tick before: nothing changes", () => {
  const f = makeFamily();
  const todo = weekly(f);
  // Jonas's tick eight days ago came from a panel a minute fast: the row
  // held its time, the log the server's.
  earlierTick(f, todo, 8, f.jonas, true, 60);
  tickBy(f, todo, f.mira); // screen B
  takeBack(f, todo); // screen A: back to the log's tick
  const restored = whole(todo);
  expect(restored).toBe("8 Jonas | 8:Jonas | completed,completed,uncompleted | t");
  takeBack(f, todo); // screen B, stale: the page sends only null
  expect(whole(todo)).toBe(restored);
});

test("a tick just after midnight, behind a fast panel's tick from just before it, is a tick for today", () => {
  const f = makeFamily();
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', 'Bed', 'daily', '${f.mira}', 1) RETURNING id;`);
  // Yesterday at 23:59 by Mira, stamped 00:03 today by a panel four minutes
  // fast; Jonas ticks at 00:02, by the real clock.
  psql(`BEGIN; SELECT set_config('kinboard.todo_system', 'on', true);
    UPDATE todos SET last_completed = now() + INTERVAL '1 minute', last_completed_day = (now() AT TIME ZONE 'UTC')::date - 1 WHERE id = '${todo}';
    DELETE FROM todo_point_awards WHERE todo_id = '${todo}' AND created_at = now();
    INSERT INTO todo_point_awards (family_id, person_id, todo_id, completion_key, points)
    VALUES ('${f.id}', '${f.mira}', '${todo}', ((now() AT TIME ZONE 'UTC')::date - 1)::text, 1);
    COMMIT;`);
  tickBy(f, todo, f.jonas);
  expect(state(todo)).toBe("0 Jonas");
  expect(paidTo(todo)).toBe("1:Mira,0:Jonas");
  expect(log(todo)).toBe("completed");
});

// Any time a screen sends is a tick for the family's today, whatever its
// clock says (066's rule). These were dropped while a time before today
// could read as a stale take-back.

/** A family whose local time is now 00:02: today began two minutes ago. */
function justAfterMidnight(): Family {
  const f = makeFamily();
  psql(`WITH o AS (SELECT ((2 - (extract(hour FROM now() AT TIME ZONE 'UTC') * 60 + extract(minute FROM now() AT TIME ZONE 'UTC'))::int) % 1440 + 1440) % 1440 AS m),
         z AS (SELECT CASE WHEN m > 720 THEN m - 1440 ELSE m END AS off FROM o)
    UPDATE settings SET value = to_jsonb('ABC' || CASE WHEN off >= 0 THEN '-' ELSE '+' END
           || lpad((abs(off) / 60)::text, 2, '0') || ':' || lpad((abs(off) % 60)::text, 2, '0'))
      FROM z WHERE family_id = '${f.id}' AND key = 'timezone';`);
  expect(psql(`SELECT to_char(now() AT TIME ZONE family_time_zone('${f.id}'), 'HH24:MI') BETWEEN '00:02' AND '00:04';`)).toBe("t");
  return f;
}
/** Done day (days before the family's today), awards and log, by the family's own today. */
const local = (f: Family, todo: string) =>
  psql(`SELECT coalesce((family_today('${f.id}') - last_completed_day)::text, '-') || ' | ' ||
               coalesce((SELECT string_agg((family_today('${f.id}') - completion_key::date)::text, ',' ORDER BY completion_key)
                           FROM todo_point_awards WHERE todo_id = t.id), '') || ' | ' ||
               coalesce((SELECT string_agg(kind || '@' || (family_today('${f.id}') - day), ',' ORDER BY at, id)
                           FROM todo_events WHERE todo_id = t.id AND kind IN ('completed', 'uncompleted')), '')
          FROM todos t WHERE id = '${todo}';`);
const slowTick = (f: Family, todo: string, behind: string) =>
  expect(asScreen(f.id, `UPDATE todos SET last_completed = clock_timestamp() - INTERVAL '${behind}' WHERE id = '${todo}';`).ok).toBe(true);

test("a screen five minutes slow, just after midnight, ticks today: yesterday's 23:58 tick stays yesterday's", () => {
  const f = justAfterMidnight();
  const todo = psql(`INSERT INTO todos (family_id, title, recurrence, person_id, points) VALUES ('${f.id}', 'Bed', 'daily', '${f.mira}', 1) RETURNING id;`);
  psql(`BEGIN; SELECT set_config('kinboard.todo_system', 'on', true);
    UPDATE todos SET last_completed = now() - INTERVAL '4 minutes', last_completed_day = family_today('${f.id}') - 1 WHERE id = '${todo}';
    DELETE FROM todo_point_awards WHERE todo_id = '${todo}' AND created_at = now();
    INSERT INTO todo_events (family_id, todo_id, kind, day, at, detail)
    VALUES ('${f.id}', '${todo}', 'completed', family_today('${f.id}') - 1, now() - INTERVAL '4 minutes', '{}'::jsonb);
    INSERT INTO todo_point_awards (family_id, person_id, todo_id, completion_key, points)
    VALUES ('${f.id}', '${f.mira}', '${todo}', (family_today('${f.id}') - 1)::text, 1);
    COMMIT;`);
  slowTick(f, todo, "5 minutes"); // 23:57 by its clock
  expect(local(f, todo)).toBe("0 | 1,0 | completed@1,completed@0");
});

test("a chore last done eight days ago, ticked by a screen five minutes slow just after midnight, is done today and paid", () => {
  const f = justAfterMidnight();
  const todo = weekly(f);
  psql(`BEGIN; SELECT set_config('kinboard.todo_system', 'on', true);
    UPDATE todos SET last_completed = now() - INTERVAL '8 days', last_completed_day = family_today('${f.id}') - 8 WHERE id = '${todo}';
    DELETE FROM todo_point_awards WHERE todo_id = '${todo}' AND created_at = now();
    INSERT INTO todo_events (family_id, todo_id, kind, day, at, detail)
    VALUES ('${f.id}', '${todo}', 'completed', family_today('${f.id}') - 8, now() - INTERVAL '8 days', '{}'::jsonb);
    INSERT INTO todo_point_awards (family_id, person_id, todo_id, completion_key, points)
    VALUES ('${f.id}', '${f.mira}', '${todo}', (family_today('${f.id}') - 8)::text, 5);
    COMMIT;`);
  slowTick(f, todo, "5 minutes");
  expect(local(f, todo)).toBe("0 | 8,0 | completed@8,completed@0");
});

test("a chore never done, ticked by a screen five minutes slow just after midnight, is done today and paid", () => {
  const f = justAfterMidnight();
  const todo = weekly(f);
  slowTick(f, todo, "5 minutes");
  expect(local(f, todo)).toBe("0 | 0 | completed@0");
});

test("a screen a day behind ticks today, at any hour: done, paid and logged for today", () => {
  const f = makeFamily();
  const todo = weekly(f);
  earlierTick(f, todo, 8, f.jonas);
  slowTick(f, todo, "1 day");
  expect(local(f, todo)).toBe("0 | 8,0 | completed@8,completed@0");
  const never = weekly(f, "Windows");
  slowTick(f, never, "1 day");
  expect(local(f, never)).toBe("0 | 0 | completed@0");
});

test("a slow screen's tick is stored within the family's today, so the page reads the chore done", () => {
  for (const behind of ["5 minutes", "1 day"]) {
    const f = justAfterMidnight();
    const todo = weekly(f);
    slowTick(f, todo, behind);
    expect(psql(`SELECT (last_completed AT TIME ZONE family_time_zone('${f.id}'))::date = family_today('${f.id}') FROM todos WHERE id = '${todo}';`), behind).toBe("t");
  }
});

test("a slow screen's second tap is a repeat: one log line, one award", () => {
  for (const behind of ["5 minutes", "1 day"]) {
    const f = justAfterMidnight();
    const todo = weekly(f);
    slowTick(f, todo, behind);
    slowTick(f, todo, behind);
    expect(local(f, todo), behind).toBe("0 | 0 | completed@0");
  }
});
