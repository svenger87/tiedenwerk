import { expect, test } from "@playwright/test";
import { POST as addCaldav } from "../src/app/api/caldav/calendars/route";
import { POST as testFeed } from "../src/app/api/calendar/test-ics/route";
import { POST as cronIcs } from "../src/app/api/cron/sync-ics/route";
import { POST as createEvent } from "../src/app/api/integration/v1/calendar/events/route";
import { PUT as putSetting } from "../src/app/api/settings/route";
import { syncAllCaldavCalendars, syncFamilyCaldavCalendars } from "../src/lib/caldav-sync";
import { syncFamilyIcsCalendars } from "../src/lib/ics-sync";
import { forgetLimits } from "./helpers/forget-limits";
import { FAMILY, OTHER_FAMILY, routeRequest, withTableDb } from "./helpers/table-db";

/**
 * The family's own settings in every calendar sync there is: how far ahead it
 * reads (`calendar_sync_range`, discussion #349), and whom an event is for, by
 * the family's rules and then by its people's names. Each sync runs for real
 * against a feed and a CalDAV server that are answered here, for a family that
 * looks a year ahead beside one that never chose. What happens when these
 * settings cannot be read is in calendar-failed-writes.
 */

const db = withTableDb();
const HOST = "http://192.168.178.20";
const CRON = "calendar-sync-settings-cron";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const compact = (date: string) => date.replaceAll("-", "");

/** One feed: soon, in 200 days, four titles to find a person in, and two whole days. */
const TITLES = { soon: "Müll", far: "Urlaub", rule: "Emma Zahnarzt", name: "Emma Turnen", prefix: "Max Schwimmen", older: "Tim Geige" };
const vevent = (uid: string, title: string, from: string, to: string) =>
  ["BEGIN:VEVENT", `UID:${uid}`, `SUMMARY:${title}`, from, to, "END:VEVENT"];
const EVENTS: Record<string, string[]> = Object.fromEntries([
  ...Object.entries(TITLES).map(([uid, title]) => {
    const on = compact(day(uid === "far" ? 200 : 5));
    return [uid, vevent(uid, title, `DTSTART:${on}T090000Z`, `DTEND:${on}T100000Z`)] as const;
  }),
  ["days", vevent("days", "Zeltlager", `DTSTART;VALUE=DATE:${compact(day(10))}`, `DTEND;VALUE=DATE:${compact(day(12))}`)],
]);
const ics = (events: string[][]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//test//EN", ...events.flat(), "END:VCALENDAR", ""].join("\r\n");

function calendarServer(url: string, init?: RequestInit): Response {
  const { pathname } = new URL(url);
  if (pathname === "/feed.ics") return new Response(ics(Object.values(EVENTS)), { headers: { "content-type": "text/calendar", etag: '"v1"' } });
  const response = (href: string, props: string) =>
    `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
  const inner = init?.method === "REPORT"
    ? Object.entries(EVENTS).map(([uid, event]) => response(`/dav/cal/${uid}.ics`, `<d:getetag>"${uid}"</d:getetag><c:calendar-data>${ics([event])}</c:calendar-data>`)).join("")
    : response(pathname, `<d:current-user-principal><d:href>/dav/me/</d:href></d:current-user-principal><c:calendar-home-set><d:href>/dav/</d:href></c:calendar-home-set><cs:getctag>v1</cs:getctag>`);
  return new Response(
    `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/">${inner}</d:multistatus>`,
    { status: 207, headers: { "content-type": "application/xml" } },
  );
}

const cronSecret = process.env.CRON_SECRET;
test.beforeEach(() => {
  forgetLimits();
  process.env.CRON_SECRET = CRON;
  db.elsewhere = calendarServer;
  const person = (id: string, name: string, more: object = {}) => ({ id, family_id: FAMILY, name, deleted_at: null, created_at: "2026-01-02", ...more });
  Object.assign(db.tables, {
    calendars: [], events: [], integration_secrets: [],
    // Out of order on purpose: "Tim" is the one added first, "Max" the first by id of two added at once.
    people: [
      person("maxine", "Maxine"), person("emma", "Emma"), person("maximilian", "Maximilian"), person("lisa", "Lisa", { created_at: "2026-01-01" }),
      person("a-timea", "Timea", { created_at: "2026-01-04" }), person("z-timon", "Timon", { created_at: "2026-01-03" }),
      person("binned", "Emma", { created_at: "2025-01-01", deleted_at: "2026-02-01" }),
      person("next-door", "Emma", { family_id: OTHER_FAMILY, created_at: "2025-01-01" }),
    ],
    settings: [
      { family_id: FAMILY, key: "calendar_sync_range", value: 365 },
      { family_id: FAMILY, key: "google_calendar", value: { mapping_rules: [{ id: "r1", person_id: "lisa", match_type: "contains", pattern: "zahnarzt", priority: 1 }] } },
    ],
  });
});
test.afterEach(() => {
  if (cronSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = cronSecret;
});

const CAL = "c1a0de00-0c03-4000-8000-0000000000a1";
const NEXT_DOOR = "c1a0de00-0c03-4000-8000-0000000000a2";
const both = (row: object, secret = false) => {
  for (const [id, family_id] of [[CAL, FAMILY], [NEXT_DOOR, OTHER_FAMILY]]) {
    db.rows("calendars").push({ id, family_id, person_id: null, ics_url: null, caldav_url: null, ...row });
    if (secret) db.rows("integration_secrets").push({ family_id, key: `caldav:${id}`, value: { username: "spec", password: "stub" } });
  }
};
const feed = () => both({ ics_url: `${HOST}/feed.ics` });
const caldav = () => both({ caldav_url: `${HOST}/dav/cal/`, caldav_server_url: `${HOST}/dav/` }, true);

const SYNCS: Array<{ name: string; run: () => Promise<unknown>; everyFamily?: boolean }> = [
  { name: "ICS, Sync now", run: async () => { feed(); return syncFamilyIcsCalendars(FAMILY); } },
  {
    name: "ICS, every half hour", everyFamily: true,
    run: async () => {
      feed();
      const request = routeRequest("POST", "/api/cron/sync-ics", undefined, { anonymous: true });
      request.headers.set("authorization", `Bearer ${CRON}`);
      return (await cronIcs(request)).json();
    },
  },
  { name: "CalDAV, Sync now", run: async () => { caldav(); return syncFamilyCaldavCalendars(FAMILY); } },
  { name: "CalDAV, every half hour", everyFamily: true, run: async () => { caldav(); return syncAllCaldavCalendars(); } },
  {
    name: "CalDAV, the first sync of a calendar just added",
    run: async () => {
      const res = await addCaldav(routeRequest("POST", "/api/caldav/calendars", {
        family_id: FAMILY, name: "spec", server_url: `${HOST}/dav/`, calendar_url: `${HOST}/dav/cal/`, username: "spec", password: "stub",
      }));
      expect(res.status).toBe(200);
    },
  },
];

for (const { name, run, everyFamily } of SYNCS) {
  test(`${name}: the family's range, its rules, its people, and whole days as days`, async () => {
    await run();
    const ours = db.rows("events").filter((e) => e.calendar_id !== NEXT_DOOR);
    expect(Object.fromEntries(ours.map((e) => [e.title, e.person_id ?? null]))).toEqual({
      Müll: null, Urlaub: null, Zeltlager: null,
      // The rule first, then the name, and of two that fit the one added first.
      "Emma Zahnarzt": "lisa", "Emma Turnen": "emma", "Max Schwimmen": "maximilian", "Tim Geige": "z-timon",
    });
    expect(ours.find((e) => e.title === "Zeltlager")).toMatchObject({ all_day: true, starts_on: day(10), ends_on: day(11) });
    expect(ours.find((e) => e.title === "Müll")).toMatchObject({ starts_on: null, ends_on: null });

    // Next door never chose a range (60 days) and has no rules, one person and neither Max nor Tim.
    const theirs = db.rows("events").filter((e) => e.calendar_id === NEXT_DOOR);
    expect(Object.fromEntries(theirs.map((e) => [e.title, e.person_id ?? null]))).toEqual(everyFamily
      ? { Müll: null, Zeltlager: null, "Emma Zahnarzt": "next-door", "Emma Turnen": "next-door", "Max Schwimmen": null, "Tim Geige": null }
      : {});
  });
}

test("trying a feed counts what the family's own range would bring", async () => {
  const count = async () => (await testFeed(routeRequest("POST", "/api/calendar/test-ics", { url: `${HOST}/feed.ics` }))).json();
  expect(await count()).toMatchObject({ ok: true, eventCount: 7 });
  db.rows("settings").shift();
  expect(await count()).toMatchObject({ ok: true, eventCount: 6 });
});

test("only the three ranges on offer are stored", async () => {
  const put = async (value: unknown) => (await putSetting(routeRequest("PUT", "/api/settings", { family_id: FAMILY, key: "calendar_sync_range", value }))).status;
  for (const bad of [0, 61, "180", null, 9999]) expect(await put(bad), String(bad)).toBe(400);
  expect(db.setting("calendar_sync_range")).toBe(365);
  expect(await put(180)).toBe(200);
  expect(db.setting("calendar_sync_range")).toBe(180);
});

test("the Integration API stores a whole-day event's days", async () => {
  db.tables.calendars = [{ id: CAL, family_id: FAMILY, google_calendar_id: null, ics_url: null, caldav_url: null, caldav_server_url: null, caldav_read_only: null }];
  db.rpc.event_change_sent = () => null;
  const request = routeRequest("POST", "/api/integration/v1/calendar/events",
    { title: "Zeltlager", calendar_id: CAL, all_day: true, start_date: "2026-12-05", end_date: "2026-12-07" }, { token: db.token(["calendar:write"]) });
  request.headers.set("idempotency-key", "spec-whole-days");
  expect((await createEvent(request)).status).toBe(201);
  expect(db.rows("events")).toMatchObject([{ all_day: true, starts_on: "2026-12-05", ends_on: "2026-12-07" }]);
});
