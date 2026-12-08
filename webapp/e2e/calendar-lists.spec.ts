import { test, expect } from "@playwright/test";
import { dayListEntries } from "../src/lib/calendar-day-list";
import { searchEventRows } from "../src/lib/calendar-search";
import { isReadOnlyCalendar, takesNewEvents } from "../src/lib/calendar-write-mode";

/**
 * The calendar page's lists, as plain functions: the day's list (one list
 * where the mini timeline and "Details" were), the search, and which
 * calendars an event can be written to. Local dates throughout.
 */

const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const ev = (id: string, start: Date, end: Date, allDay = false) => ({ id, title: id, start, end, allDay, color: "#000" });

test.describe("the day's list", () => {
  const wed = at(2026, 12, 9);
  const thu = at(2026, 12, 10);
  const fri = at(2026, 12, 11);
  const trip = ev("Klassenfahrt", at(2026, 12, 9, 8), at(2026, 12, 11, 16));
  const market = ev("Weihnachtsmarkt", at(2026, 12, 9, 17), at(2026, 12, 9, 20));
  const dentist = ev("Zahnarzt", at(2026, 12, 9, 7, 30), at(2026, 12, 9, 8, 15));
  const away = ev("Dienstreise", at(2026, 12, 10), at(2026, 12, 11, 23, 59), true);
  const film = ev("Spieleabend", at(2026, 12, 12, 20), at(2026, 12, 13, 1, 30));

  test("a timed trip over three days says when it starts, that it runs all day, and when it ends", () => {
    expect(dayListEntries([trip], wed)[0].when).toEqual({ kind: "from", start: trip.start, lastDay: fri });
    expect(dayListEntries([trip], thu)[0].when).toEqual({ kind: "allDay", continues: true });
    expect(dayListEntries([trip], fri)[0].when).toEqual({ kind: "until", end: trip.end });
  });

  test("all-day first, then by start; only the day's events", () => {
    const list = dayListEntries([market, trip, dentist, away], wed).map((e) => e.event.id);
    expect(list).toEqual(["Zahnarzt", "Klassenfahrt", "Weihnachtsmarkt"]);
    expect(dayListEntries([market, trip, away], thu).map((e) => e.event.id)).toEqual(["Dienstreise", "Klassenfahrt"]);
    expect(dayListEntries([away], thu)[0].when).toEqual({ kind: "allDay", continues: false });
  });

  test("an evening past midnight is on both days, until its end on the second", () => {
    expect(dayListEntries([film], at(2026, 12, 12))[0].when).toEqual({ kind: "from", start: film.start, lastDay: at(2026, 12, 13) });
    expect(dayListEntries([film], at(2026, 12, 13))[0].when).toEqual({ kind: "until", end: film.end });
    expect(dayListEntries([dentist], wed)[0].when).toEqual({ kind: "range", start: dentist.start, end: dentist.end });
  });
});

test.describe("search", () => {
  const row = (id: string, start: string, end: string, extra: Partial<{ location: string; description: string }> = {}) => ({
    id,
    title: `Zahnarzt ${id}`,
    start_at: start,
    end_at: end,
    location: extra.location ?? null,
    description: extra.description ?? null,
  });
  const now = new Date("2026-12-08T10:00:00Z");
  // 24 past visits, oldest first, as the events query returns them, then today's and next month's.
  const past = Array.from({ length: 24 }, (_, i) => {
    const d = new Date(Date.UTC(2024, i, 10, 8));
    return row(`p${i}`, d.toISOString(), new Date(d.getTime() + 3_600_000).toISOString());
  });
  const today = row("today", "2026-12-08T07:30:00Z", "2026-12-08T08:15:00Z");
  const ongoing = row("now", "2026-12-08T09:30:00Z", "2026-12-08T11:00:00Z");
  const next = row("next", "2027-01-12T08:00:00Z", "2027-01-12T09:00:00Z");
  const rows = [...past, today, ongoing, next];

  test("what's coming comes first, soonest first, then the past, newest first", () => {
    const result = searchEventRows(rows, "zahnarzt", now, 20);
    expect(result.total).toBe(27);
    expect(result.hits.slice(0, 2).map((h) => [h.row.id, h.past])).toEqual([["now", false], ["next", false]]);
    // Today's earlier appointment is over: the first of the past, above 2025's.
    expect(result.hits[2].row.id).toBe("today");
    expect(result.hits[2].past).toBe(true);
    expect(result.hits[3].row.id).toBe("p23");
    expect(result.hits).toHaveLength(20);
    expect(result.hits.map((h) => h.row.id), "the oldest visits are the ones left out").not.toContain("p0");
  });

  test("more shows more", () => {
    expect(searchEventRows(rows, "zahnarzt", now, 40).hits).toHaveLength(27);
  });

  test("matches title, place and description, ignoring case; under two letters it does not search", () => {
    const r = [row("a", "2026-12-09T10:00:00Z", "2026-12-09T11:00:00Z", { location: "Lange Straße" }), row("b", "2026-12-09T10:00:00Z", "2026-12-09T11:00:00Z", { description: "Thema: Weihnachtsfeier" })];
    expect(searchEventRows(r, "LANGE straße", now, 20).hits.map((h) => h.row.id)).toEqual(["a"]);
    expect(searchEventRows(r, "weih", now, 20).hits.map((h) => h.row.id)).toEqual(["b"]);
    expect(searchEventRows(r, "w", now, 20).total).toBe(0);
  });
});

test.describe("which calendars take events", () => {
  const base = { id: "c", google_calendar_id: null, ics_url: null, caldav_url: null, caldav_server_url: null, caldav_read_only: null, is_holidays: false, is_waste_collection: false };

  test("a subscription is read-only: nothing to edit, nothing to add to", () => {
    const ics = { ...base, ics_url: "https://example.invalid/schule.ics" };
    expect(isReadOnlyCalendar(ics)).toBe(true);
    expect(takesNewEvents(ics)).toBe(false);
    const caldavRo = { ...base, caldav_url: "https://dav.invalid/x", caldav_read_only: true };
    expect(isReadOnlyCalendar(caldavRo)).toBe(true);
  });

  test("the waste and holiday calendars are not offered for a new event", () => {
    const waste = { ...base, is_waste_collection: true };
    expect(takesNewEvents(waste)).toBe(false);
    expect(takesNewEvents({ ...base, is_holidays: true })).toBe(false);
    expect(isReadOnlyCalendar(waste)).toBe(false);
  });

  test("own, Google and CalDAV calendars take both", () => {
    for (const c of [base, { ...base, google_calendar_id: "g" }, { ...base, caldav_url: "https://dav.invalid/y" }]) {
      expect(isReadOnlyCalendar(c)).toBe(false);
      expect(takesNewEvents(c)).toBe(true);
    }
  });
});
