import { test, expect } from "@playwright/test";
import { dayTimeline } from "../src/lib/calendar-timeline";
import { dayListEntries } from "../src/lib/calendar-day-list";
import { PostgrestClient } from "@supabase/postgrest-js";
import { searchCalendarEvents } from "../src/lib/calendar-search";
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
  const now = new Date("2026-12-08T10:00:00Z");
  const page = (ids: string[], count: number) => ({ rows: ids.map((id) => ({ id })), count });

  /** A client whose PostgREST answers the upcoming half and the past half, and notes what it was asked. */
  function stub(upcoming: ReturnType<typeof page>, past: ReturnType<typeof page>) {
    const asked: URLSearchParams[] = [];
    const db = new PostgrestClient("http://db.invalid", {
      fetch: async (input) => {
        const params = new URL(String(input)).searchParams;
        asked.push(params);
        const answer = params.get("end_at")?.startsWith("gt.") ? upcoming : past;
        return new Response(JSON.stringify(answer.rows), { status: 206, headers: { "content-range": `0-${answer.rows.length}/${answer.count}` } });
      },
    });
    return { db: db as never, asked };
  }

  test("what's coming comes first, then the past, and the rest is counted", async () => {
    const { db } = stub(page(["now", "next"], 2), page(["today", "p23", "p22"], 25));
    const { hits, total } = await searchCalendarEvents<{ id: string }>(db, "fam", "zahnarzt", now, 3);
    expect(hits.map((h) => [h.row.id, h.past])).toEqual([["now", false], ["next", false], ["today", true]]);
    expect(total).toBe(27);
  });

  test("the database does the search: a limited number of the family's rows, soonest and newest first", async () => {
    const { db, asked } = stub(page([], 0), page([], 0));
    await searchCalendarEvents(db, "fam", "zahnarzt", now, 20);
    expect(asked).toHaveLength(2);
    for (const params of asked) {
      expect(params.get("limit")).toBe("20");
      expect(params.get("calendar.family_id")).toBe("eq.fam");
      expect(params.get("or")).toContain('title.imatch."zahnarzt"');
    }
    expect(asked.map((p) => [p.get("end_at"), p.get("order")])).toEqual([
      [`gt.${now.toISOString()}`, "start_at.asc,id.asc"],
      [`lte.${now.toISOString()}`, "start_at.desc,id.asc"],
    ]);
  });

  test("under two letters it does not ask", async () => {
    const { db, asked } = stub(page(["a"], 1), page([], 0));
    expect(await searchCalendarEvents(db, "fam", " z ", now, 20)).toEqual({ hits: [], total: 0 });
    expect(asked).toHaveLength(0);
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

test.describe("selected day timeline", () => {
  const day = at(2026, 12, 14);
  const clock = (hour: number, minute = 0) => at(2026, 12, 14, hour, minute);

  test("a birthday stays above the grid and a nested overlap is counted once", () => {
    const birthday = ev("Birthday", day, clock(24), true);
    const result = dayTimeline([
      birthday,
      ev("Dentist", clock(14), clock(15, 30)),
      ev("Practice", clock(14, 30), clock(16)),
      ev("Call", clock(15), clock(15, 15)),
      ev("Piano", clock(17), clock(18, 30)),
    ], day);
    expect(result.allDay).toEqual([birthday]);
    expect(result.overlaps).toEqual([{ from: 870, to: 930 }]);
    expect(result.gaps).toEqual([{ from: 960, to: 1020 }]);
    expect(result.placements.at(-1)?.width).toBe(1);
  });

  test("short adjacent appointments occupy separate rows at full width", () => {
    const result = dayTimeline([
      ev("A", clock(8), clock(8, 5)), ev("B", clock(8, 5), clock(8, 10)),
    ], day);
    expect(result.placements.map(p => p.width)).toEqual([1, 1]);
    expect(result.overlaps).toEqual([]);
    expect(result.gaps).toEqual([]);
  });

  test("midnight is exclusive and clipping preserves the original event for editing", () => {
    const trip = ev("Trip", clock(23), clock(26));
    const first = dayTimeline([trip], day).placements[0].event;
    expect(first.original).toBe(trip);
    expect([first.from, first.to]).toEqual([1380, 1440]);
    const second = dayTimeline([trip], clock(24)).placements[0].event;
    expect([second.from, second.to]).toEqual([0, 120]);
    const late = ev("Ends at midnight", clock(22), clock(24));
    expect(dayTimeline([late], day).placements[0].event.to).toBe(1440);
    expect(dayTimeline([late], clock(24)).placements).toEqual([]);
  });
});
