import { expect, test } from "@playwright/test";
import { dueLabel, isDoneToday, placementsOf, todoDueKey, todoSections, type DueTask } from "../src/lib/todo-due";

/**
 * The task page's days (lib/todo-due.ts): when a task is next due, what its
 * row says about it, which section it sits in, and the header's counts. The
 * days are counted on the family's calendar, not in 24-hour steps from the
 * moment of the last tick, so neither the time of day nor a daylight-saving
 * change nor the zone this test runs in moves them. No stack.
 */

const BERLIN = "Europe/Berlin";
const task = (over: Partial<DueTask> = {}): DueTask => ({
  id: Math.random().toString(36).slice(2),
  completed: false,
  recurrence: "once",
  last_completed: null,
  due_date: null,
  created_at: "2026-10-01T08:00:00Z",
  ...over,
});
/** `hh:mm` on `day` in Berlin, as an instant. */
const berlin = (day: string, hhmm: string): Date => {
  // Find the instant whose Berlin wall time is day hh:mm (offset +1 or +2).
  for (const offset of ["+01:00", "+02:00"]) {
    const at = new Date(`${day}T${hhmm}:00${offset}`);
    const wall = new Intl.DateTimeFormat("sv-SE", { timeZone: BERLIN, dateStyle: "short", timeStyle: "short" }).format(at);
    if (wall === `${day} ${hhmm}`) return at;
  }
  throw new Error(`no Berlin ${day} ${hhmm}`);
};

test.describe("next due day", () => {
  test("a weekly chore done Monday 11:00 is due the next Monday, also when it is looked at at 06:00 (was one day late)", () => {
    const bath = task({ recurrence: "weekly", last_completed: berlin("2026-12-07", "11:00").toISOString() });
    const now = berlin("2026-12-09", "06:00");
    expect(todoDueKey(bath, now, "2026-12-09", BERLIN)).toBe("2026-12-14");
    // "In 5 Tagen" -- the page said "In 6 Tagen" from 00:00 to 11:00 every day.
    expect(dueLabel(bath, "2026-12-14", "2026-12-09")).toEqual({ kind: "inDays", days: 5 });
  });

  test("fortnightly and daily the same way", () => {
    const sheets = task({ recurrence: "biweekly", last_completed: berlin("2026-12-01", "10:00").toISOString() });
    expect(todoDueKey(sheets, berlin("2026-12-09", "06:00"), "2026-12-09", BERLIN)).toBe("2026-12-15");
    expect(dueLabel(sheets, "2026-12-15", "2026-12-09")).toEqual({ kind: "inDays", days: 6 });
    const room = task({ recurrence: "daily", last_completed: berlin("2026-12-09", "08:00").toISOString() });
    expect(todoDueKey(room, berlin("2026-12-09", "23:59"), "2026-12-09", BERLIN)).toBe("2026-12-10");
  });

  test("across the October clock change: done Saturday 23:30 summer time, due the Saturday after, five days out on Monday 00:30 winter time", () => {
    const bins = task({ recurrence: "weekly", last_completed: berlin("2026-10-24", "23:30").toISOString() });
    const monday = berlin("2026-10-26", "00:30");
    expect(todoDueKey(bins, monday, "2026-10-26", BERLIN)).toBe("2026-10-31");
    expect(dueLabel(bins, "2026-10-31", "2026-10-26")).toEqual({ kind: "inDays", days: 5 });
  });

  test("across the March clock change the other way", () => {
    const bins = task({ recurrence: "daily", last_completed: berlin("2027-03-27", "23:30").toISOString() });
    expect(todoDueKey(bins, berlin("2027-03-28", "03:30"), "2027-03-28", BERLIN)).toBe("2027-03-28");
  });

  test("in the family's zone, not the screen's: 23:30 in Berlin is already the next day", () => {
    // 22:30 UTC on 7 Dec is 23:30 in Berlin, 17:30 in New York.
    const done = "2026-12-07T22:30:00Z";
    const weekly = task({ recurrence: "weekly", last_completed: done });
    const now = new Date("2026-12-08T12:00:00Z");
    expect(todoDueKey(weekly, now, "2026-12-08", BERLIN)).toBe("2026-12-14");
    expect(todoDueKey(weekly, now, "2026-12-08", "America/New_York")).toBe("2026-12-14");
    const late = "2026-12-07T23:30:00Z"; // 00:30 on the 8th in Berlin, 18:30 on the 7th in New York
    expect(todoDueKey(task({ recurrence: "weekly", last_completed: late }), now, "2026-12-08", BERLIN)).toBe("2026-12-15");
    expect(todoDueKey(task({ recurrence: "weekly", last_completed: late }), now, "2026-12-08", "America/New_York")).toBe("2026-12-14");
  });

  test("a one-off's due date is its own day, whatever the zone", () => {
    expect(todoDueKey(task({ due_date: "2026-12-10" }), new Date("2026-12-09T23:30:00Z"), "2026-12-10", BERLIN)).toBe("2026-12-10");
    expect(todoDueKey(task(), new Date(), "2026-12-10", BERLIN)).toBeNull();
  });

  test("a repeating task never done is due today, or on its date", () => {
    expect(todoDueKey(task({ recurrence: "weekly" }), new Date(), "2026-12-09", BERLIN)).toBe("2026-12-09");
    expect(todoDueKey(task({ recurrence: "weekly", due_date: "2026-12-12" }), new Date(), "2026-12-09", BERLIN)).toBe("2026-12-12");
  });

  test("picked weekdays and monthly come from the shared rules", () => {
    // Mon/Wed/Fri, made 1 Dec (a Tuesday), never done: due Wednesday 2 Dec.
    const flowers = task({ recurrence: "days:MO,WE,FR", created_at: "2026-12-01T09:00:00Z" });
    expect(todoDueKey(flowers, berlin("2026-12-09", "06:00"), "2026-12-09", BERLIN)).toBe("2026-12-02");
    const smoke = task({ recurrence: "monthly", due_date: "2026-11-09", last_completed: "2026-11-09T09:00:00Z" });
    expect(todoDueKey(smoke, berlin("2026-12-09", "06:00"), "2026-12-09", BERLIN)).toBe("2026-12-09");
  });
});

test.describe("what a row says", () => {
  test("a done task says nothing about its date (was \"In -11 Tagen\")", () => {
    expect(dueLabel(task({ completed: true, due_date: "2026-11-28" }), "2026-11-28", "2026-12-09")).toBeNull();
  });

  test("today is today, not overdue; overdue counts whole days", () => {
    expect(dueLabel(task(), "2026-12-09", "2026-12-09")).toEqual({ kind: "today" });
    expect(dueLabel(task(), "2026-12-10", "2026-12-09")).toEqual({ kind: "tomorrow" });
    expect(dueLabel(task(), "2026-12-04", "2026-12-09")).toEqual({ kind: "overdue", days: 5 });
    expect(dueLabel(task(), "2026-12-16", "2026-12-09")).toEqual({ kind: "inDays", days: 7 });
    expect(dueLabel(task(), "2026-12-20", "2026-12-09")).toEqual({ kind: "date" });
  });
});

test.describe("done today", () => {
  test("a plain repeating chore ticked today is done today until it comes round", () => {
    const now = berlin("2026-12-09", "18:00");
    const room = task({ recurrence: "daily", last_completed: berlin("2026-12-09", "07:00").toISOString() });
    expect(isDoneToday(room, now, "2026-12-09", BERLIN)).toBe(true);
    // Ticked yesterday: not today's.
    const yesterday = task({ recurrence: "weekly", last_completed: berlin("2026-12-08", "07:00").toISOString() });
    expect(isDoneToday(yesterday, now, "2026-12-09", BERLIN)).toBe(false);
    // One-offs are "completed", never "done today".
    expect(isDoneToday(task({ completed: true }), now, "2026-12-09", BERLIN)).toBe(false);
  });

  test("a chore taken back (last tick moved back to an earlier day) is not done today, whatever last_completed_day still says", () => {
    const now = berlin("2026-12-09", "18:00");
    const back = task({ recurrence: "daily", last_completed: berlin("2026-12-08", "07:00").toISOString(), last_completed_day: "2026-12-09" });
    expect(isDoneToday(back, now, "2026-12-09", BERLIN)).toBe(false);
  });

  test("a turn-taking chore is done today when today's turn is ticked", () => {
    const dishes = task({
      recurrence: "daily", rotation_person_ids: ["a", "b"], track_completion: true,
      schedule_start_day: "2026-12-01", schedule_anchor_day: "2026-12-01",
      last_completed: berlin("2026-12-09", "08:00").toISOString(), last_completed_day: "2026-12-09",
    });
    expect(isDoneToday(dishes, berlin("2026-12-09", "18:00"), "2026-12-09", BERLIN)).toBe(true);
    expect(isDoneToday({ ...dishes, last_completed_day: "2026-12-08" }, berlin("2026-12-09", "18:00"), "2026-12-09", BERLIN)).toBe(false);
  });
});

test.describe("sections and the header line", () => {
  const now = berlin("2026-12-09", "06:00");
  const today = "2026-12-09";
  const overdue = task({ title: "tax", due_date: "2026-12-04" } as Partial<DueTask>);
  const dueToday = task({ due_date: "2026-12-09" });
  const later = task({ due_date: "2026-12-20" });
  const undated = task();
  const done = task({ completed: true, due_date: "2026-11-28" });
  const doneToo = task({ completed: true });
  const choreDue = task({ recurrence: "weekly", last_completed: berlin("2026-12-02", "09:00").toISOString() });
  const choreLate = task({ recurrence: "weekly", last_completed: berlin("2026-11-29", "18:00").toISOString() });
  const choreDoneToday = task({ recurrence: "daily", last_completed: berlin("2026-12-09", "05:30").toISOString() });
  const choreNotYet = task({ recurrence: "weekly", last_completed: berlin("2026-12-07", "11:00").toISOString() });
  const all = [overdue, dueToday, later, undated, done, doneToo, choreDue, choreLate, choreDoneToday, choreNotYet];

  test("each task sits in one section, and a chore done today stays among today's with its check", () => {
    const s = todoSections(all, now, today, BERLIN);
    expect(s.overdue).toEqual([overdue, choreLate]);
    expect(s.recurring).toEqual([choreDue, choreDoneToday]);
    expect(s.today).toEqual([dueToday]);
    expect(s.upcoming).toEqual([later, undated, choreNotYet]);
    expect(s.completed).toEqual([done, doneToo]);
    const placed = [...s.overdue, ...s.recurring, ...s.today, ...s.upcoming, ...s.completed];
    expect(placed).toHaveLength(all.length);
    expect(new Set(placed).size).toBe(all.length);
  });

  test("the header's numbers are the sections' rows (was \"3 heute\" over a list of 1)", () => {
    const s = todoSections(all, now, today, BERLIN);
    // Today: the open repeating ones due plus the one-offs due today.
    expect(s.counts).toEqual({ today: 2, overdue: 2, done: 3 });
    expect(s.counts.today).toBe(s.recurring.filter((t) => !isDoneToday(t, now, today, BERLIN)).length + s.today.length);
    expect(s.counts.overdue).toBe(s.overdue.length);
    // Done: every ticked row the list shows -- the Erledigt section and the chores ticked today.
    expect(s.counts.done).toBe(s.completed.length + s.recurring.filter((t) => isDoneToday(t, now, today, BERLIN)).length);
  });

  test("the order inside a section is kept as given (the page sorts first)", () => {
    const s = todoSections([later, undated], now, today, BERLIN);
    expect(s.upcoming).toEqual([later, undated]);
  });

  test("a chore ticked today stays exactly where it stood: same section, same place (owner: \"so the list doesn't jump\")", () => {
    const at = (day: string) => berlin(day, "09:00").toISOString();
    const late = task({ recurrence: "weekly", last_completed: at("2026-11-29") });
    const lateToo = task({ recurrence: "weekly", last_completed: at("2026-11-30") });
    const a = task({ recurrence: "weekly", last_completed: at("2026-12-02") });
    const b = task({ recurrence: "weekly", last_completed: at("2026-12-02") });
    const c = task({ recurrence: "daily", last_completed: at("2026-12-08") });
    const early = task({ recurrence: "weekly", last_completed: at("2026-12-07") });
    const before = todoSections([late, lateToo, a, b, c, early], now, today, BERLIN);
    expect(before.overdue).toEqual([late, lateToo]);
    expect(before.recurring).toEqual([a, b, c]);
    expect(before.upcoming).toEqual([early]);
    const placed = placementsOf(before);

    // Ticked today: the first overdue one, the first of three due, and one not due yet.
    const ticked = (t: DueTask) => ({ ...t, last_completed: berlin(today, "06:00").toISOString(), last_completed_day: today });
    const list = [ticked(late), lateToo, ticked(a), b, c, ticked(early)];
    const after = todoSections(list, now, today, BERLIN, placed);
    expect(after.overdue.map((t) => t.id)).toEqual([late.id, lateToo.id]);
    expect(after.recurring.map((t) => t.id)).toEqual([a.id, b.id, c.id]);
    expect(after.upcoming.map((t) => t.id)).toEqual([early.id]);
    // The numbers are the open rows: what was ticked counts as done.
    expect(after.open).toMatchObject({ overdue: 1, recurring: 2, upcoming: 0 });
    expect(after.counts).toEqual({ today: 2, overdue: 1, done: 3 });

    // Without a placement (ticked before the page opened) it sits with the repeating ones, at the end.
    const fresh = todoSections(list, now, today, BERLIN);
    expect(fresh.recurring.map((t) => t.id)).toEqual([b.id, c.id, late.id, a.id, early.id]);
  });
});

