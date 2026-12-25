import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { DAVClient } from "tsdav";
import { CaldavConflictError, updateCaldavEvent } from "../src/lib/caldav-client";
import { patchCaldavCalendarObject } from "../src/lib/caldav-serialize";
import { parseIcsEvents } from "../src/lib/ics-fetcher";
import type { ExportEvent } from "../src/lib/ics-export";

/**
 * Correcting a title on the wall used to PUT a calendar object built from the
 * stored row over the one on the server. The row knows a title, a place, a
 * description and two instants, so the reminder set on the phone, the guests,
 * the categories and the time zone were gone afterwards, without a conflict
 * and without a word.
 */

const BERLIN = "Europe/Berlin";
const UID = "arzt-1@phone";

const OBJECT = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Apple Inc.//iOS 26//EN",
  "BEGIN:VTIMEZONE",
  "TZID:Europe/Berlin",
  "BEGIN:DAYLIGHT",
  "DTSTART:19810329T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
  "TZNAME:CEST",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0200",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "DTSTART:19961027T030000",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
  "TZNAME:CET",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "END:STANDARD",
  "END:VTIMEZONE",
  "BEGIN:VEVENT",
  `UID:${UID}`,
  "DTSTAMP:20260101T000000Z",
  "SEQUENCE:3",
  "DTSTART;TZID=Europe/Berlin:20261005T090000",
  "DTEND;TZID=Europe/Berlin:20261005T100000",
  "SUMMARY;LANGUAGE=de:Zahnartz",
  "LOCATION:Praxis Dr. Weiß\\, Hauptstr. 1",
  "ORGANIZER;CN=\"Anna: Muster\":mailto:anna@example.test",
  // Folded by the server, as a long line is.
  "ATTENDEE;CN=\"Muster, Ben\";PARTSTAT=ACCEPTED;ROLE=REQ-PARTICIPANT:mailto:",
  " ben@example.test",
  "CATEGORIES:Gesundheit",
  "CLASS:PRIVATE",
  "URL:https://example.test/termin",
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "DESCRIPTION:Erinnerung",
  "SUMMARY:Alarm",
  "TRIGGER:-PT1H",
  "END:VALARM",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

/** The row the sync stores for OBJECT. */
const ROW: ExportEvent = {
  id: "ev-1",
  title: "Zahnartz",
  description: null,
  location: "Praxis Dr. Weiß, Hauptstr. 1",
  start_at: "2026-10-05T07:00:00.000Z",
  end_at: "2026-10-05T08:00:00.000Z",
  all_day: false,
};

const patch = (change: Partial<ExportEvent>, object = OBJECT) =>
  patchCaldavCalendarObject(object, { ...ROW, ...change }, UID, BERLIN);
/** Lines of `before` that `after` no longer has, and the other way round; DTSTAMP moves with every write. */
const difference = (before: string, after: string) => {
  const lines = (s: string) => s.split("\r\n").filter((l) => !l.startsWith("DTSTAMP:"));
  return {
    gone: lines(before).filter((l) => !lines(after).includes(l)),
    added: lines(after).filter((l) => !lines(before).includes(l)),
  };
};
const read = (object: string) =>
  parseIcsEvents(object, { start: new Date("2026-01-01T00:00:00Z"), end: new Date("2027-12-31T00:00:00Z") })[0];

test.describe("an edit changes its own property and nothing else", () => {
  test("the title", () => {
    expect(difference(OBJECT, patch({ title: "Zahnarzt" }))).toEqual({
      gone: ["SUMMARY;LANGUAGE=de:Zahnartz"],
      added: ["SUMMARY:Zahnarzt"],
    });
  });

  test("the time, still written in the event's own zone", () => {
    const patched = patch({ start_at: "2026-10-05T08:30:00.000Z", end_at: "2026-10-05T09:30:00.000Z" });
    expect(difference(OBJECT, patched)).toEqual({
      gone: ["DTSTART;TZID=Europe/Berlin:20261005T090000", "DTEND;TZID=Europe/Berlin:20261005T100000"],
      added: ["DTSTART;TZID=Europe/Berlin:20261005T103000", "DTEND;TZID=Europe/Berlin:20261005T113000"],
    });
    expect(read(patched)).toMatchObject({ start_at: "2026-10-05T08:30:00.000Z", end_at: "2026-10-05T09:30:00.000Z" });
  });

  test("a description added goes to the event, not into its alarm", () => {
    const patched = patch({ description: "Versichertenkarte" });
    expect(difference(OBJECT, patched)).toEqual({ gone: [], added: ["DESCRIPTION:Versichertenkarte"] });
    expect(read(patched).description).toBe("Versichertenkarte");
    expect(patched.indexOf("DESCRIPTION:Versichertenkarte")).toBeLessThan(patched.indexOf("BEGIN:VALARM"));
  });

  test("the place, with the map pin that belonged to the old one", () => {
    const pinned = OBJECT.replace("CATEGORIES:", "GEO:52.5;13.4\r\nX-APPLE-STRUCTURED-LOCATION;VALUE=URI:geo:52.5,13.4\r\nCATEGORIES:");
    expect(difference(pinned, patch({ location: null }, pinned))).toEqual({
      gone: ["LOCATION:Praxis Dr. Weiß\\, Hauptstr. 1", "GEO:52.5;13.4", "X-APPLE-STRUCTURED-LOCATION;VALUE=URI:geo:52.5,13.4"],
      added: [],
    });
    // Another edit leaves the pin where it is.
    expect(difference(pinned, patch({ title: "Zahnarzt" }, pinned)).gone).toEqual(["SUMMARY;LANGUAGE=de:Zahnartz"]);
  });

  test("timed to all-day and back", () => {
    const allDay = patch({ all_day: true, starts_on: "2026-10-05", ends_on: "2026-10-06" });
    expect(difference(OBJECT, allDay).added).toEqual(["DTSTART;VALUE=DATE:20261005", "DTEND;VALUE=DATE:20261007"]);
    expect(allDay).toContain("TRIGGER:-PT1H");
    expect(read(patch({}, allDay))).toMatchObject({ all_day: false, start_at: ROW.start_at, end_at: ROW.end_at });
  });
});

test.describe("times that cannot be kept in the server's form are written in UTC", () => {
  test("an hour that exists twice, the night the clocks go back", () => {
    // 01:30Z is the second 02:30 in Berlin; wall-clock time alone would read as the first.
    const night = { start_at: "2026-10-25T01:30:00.000Z", end_at: "2026-10-25T03:00:00.000Z" };
    expect(read(patch(night))).toMatchObject(night);
  });

  test("a zone name only that server knows", () => {
    const odd = OBJECT.replaceAll("Europe/Berlin", "Haus Zeit");
    const patched = patch({ start_at: "2026-10-05T11:00:00.000Z", end_at: "2026-10-05T12:00:00.000Z" }, odd);
    expect(patched).toContain("\r\nDTSTART:20261005T110000Z\r\n");
    expect(patched).toContain("TRIGGER:-PT1H");
  });

  test("a duration gives way to the new end", () => {
    const lasting = OBJECT.replace("DTEND;TZID=Europe/Berlin:20261005T100000", "DURATION:PT1H");
    expect(difference(lasting, patch({ title: "Zahnarzt" }, lasting)).gone).toEqual(["SUMMARY;LANGUAGE=de:Zahnartz"]);
    const longer = patch({ end_at: "2026-10-05T10:00:00.000Z" }, lasting);
    expect(longer).not.toContain("DURATION:");
    expect(read(longer).end_at).toBe("2026-10-05T10:00:00.000Z");
  });
});

test("an object without the event, or one that repeats now, is refused rather than rebuilt", () => {
  expect(() => patch({ title: "x" }, "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n")).toThrow(/does not contain/);
  expect(() => patch({ title: "x" }, OBJECT.replace("CLASS:", "RRULE:FREQ=WEEKLY\r\nCLASS:"))).toThrow(/repeats/);
});

// ---------------------------------------------------------------------------
// The two requests, against a server that keeps ETags as CalDAV servers do
// ---------------------------------------------------------------------------

test.describe("updateCaldavEvent", () => {
  let server: Server;
  let href = "";
  let stored: { body: string; version: number } | null;
  let onRead: (() => void) | undefined;
  const etag = () => `"v${stored?.version}"`;

  test.beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.headers.authorization !== "Basic claude") return void res.writeHead(401).end();
        if (!stored) return void res.writeHead(404).end();
        if (req.method === "GET") {
          res.writeHead(200, { "content-type": "text/calendar", etag: etag() }).end(stored.body);
          return onRead?.();
        }
        if (req.headers["if-match"] && req.headers["if-match"] !== etag()) return void res.writeHead(412).end();
        stored = { body, version: stored.version + 1 };
        res.writeHead(204, { etag: etag() }).end();
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    href = `http://127.0.0.1:${(server.address() as AddressInfo).port}/cal/arzt-1.ics`;
  });
  test.afterAll(() => { server.close(); });
  test.beforeEach(() => {
    stored = { body: OBJECT, version: 1 };
    onRead = undefined;
  });

  const client = {
    authHeaders: { authorization: "Basic claude" },
    updateCalendarObject: ({ calendarObject }: { calendarObject: { url: string; data: string; etag?: string } }) =>
      fetch(calendarObject.url, {
        method: "PUT",
        body: calendarObject.data,
        headers: { authorization: "Basic claude", ...(calendarObject.etag ? { "If-Match": calendarObject.etag } : {}) },
      }),
  } as unknown as DAVClient;
  const calendar = () => ({ caldavUrl: new URL("/cal/", href).href, serverUrl: new URL("/", href).href });
  const revise = (current: string) => patch({ title: "Zahnarzt" }, current);

  test("the alarm and the guests survive, and the new ETag comes back", async () => {
    expect(await updateCaldavEvent(client, calendar(), href, revise, "\"v1\"")).toEqual({ href, etag: "\"v2\"" });
    expect(stored?.body).toContain("SUMMARY:Zahnarzt");
    expect(stored?.body).toContain("TRIGGER:-PT1H");
    expect(stored?.body).toContain("mailto:\r\n ben@example.test");
  });

  test("an event changed on a phone since the last sync is a conflict and is not overwritten", async () => {
    stored = { body: OBJECT.replace("Zahnartz", "Phone"), version: 2 };
    await expect(updateCaldavEvent(client, calendar(), href, revise, "\"v1\"")).rejects.toBeInstanceOf(CaldavConflictError);
    expect(stored?.body).toContain("Phone");
  });

  test("without a stored ETag, a change between the read and the write is still a conflict", async () => {
    onRead = () => { stored = { body: OBJECT.replace("Zahnartz", "Phone"), version: 2 }; };
    await expect(updateCaldavEvent(client, calendar(), href, revise, null)).rejects.toBeInstanceOf(CaldavConflictError);
    expect(stored?.body).toContain("Phone");
  });

  test("an event deleted on a phone is a conflict, not a new event", async () => {
    stored = null;
    await expect(updateCaldavEvent(client, calendar(), href, revise, "\"v1\"")).rejects.toBeInstanceOf(CaldavConflictError);
    expect(stored).toBeNull();
  });
});
