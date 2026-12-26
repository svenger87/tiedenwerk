import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DAVClient } from "tsdav";
import { assertOnCalendarServer, deleteCaldavEvent, updateCaldavEvent } from "../src/lib/caldav-client";

/**
 * A CalDAV event is changed and deleted only on its calendar's own server:
 * its address must share its origin with the calendar's (lib/caldav-client.ts,
 * assertOnCalendarServer). Two real listeners: the calendar's, and another
 * that gets no request.
 */

const ICAL = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";

async function listener(): Promise<{ server: Server; origin: string; seen: string[] }> {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} ${req.headers.authorization ? "with account" : "without account"}`);
    res.writeHead(204, { ETag: '"2"' }).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

test("a change or delete reaches the calendar's server, and no other one", async () => {
  const own = await listener();
  const other = await listener();
  try {
    const calendar = { caldavUrl: `${own.origin}/dav/family/`, serverUrl: `${own.origin}/dav/` };
    const client = new DAVClient({
      serverUrl: calendar.serverUrl,
      credentials: { username: "u", password: "p" },
      authMethod: "Basic",
      defaultAccountType: "caldav",
    });
    // login() walks a real server; the header it would set is all these two need.
    client.authHeaders = { authorization: "Basic dTpw" };

    const href = `${own.origin}/dav/family/a.ics`;
    expect(await updateCaldavEvent(client, calendar, href, () => ICAL, '"1"')).toEqual({ href, etag: '"2"' });
    await deleteCaldavEvent(client, calendar, href, '"2"');
    expect(own.seen).toEqual(["GET /dav/family/a.ics with account", "PUT /dav/family/a.ics with account", "DELETE /dav/family/a.ics with account"]);

    const foreign = `${other.origin}/dav/family/a.ics`;
    await expect(updateCaldavEvent(client, calendar, foreign, () => ICAL, null)).rejects.toThrow("not on its calendar's server");
    await expect(deleteCaldavEvent(client, calendar, foreign, null)).rejects.toThrow("not on its calendar's server");
    expect(other.seen, "nothing was sent there, not even the read before a change").toEqual([]);
  } finally {
    own.server.close();
    other.server.close();
  }
});

test("which addresses count as the calendar's server", () => {
  const calendar = { caldavUrl: "https://p42-caldav.example.com/1/calendars/home/", serverUrl: "https://caldav.example.com/" };
  const ok = (href: string) => assertOnCalendarServer(href, calendar);
  expect(ok("https://p42-caldav.example.com/1/calendars/home/a%40b.ics")).toBe("https://p42-caldav.example.com/1/calendars/home/a%40b.ics");
  expect(ok("https://caldav.example.com/1/a.ics"), "the address signed in at").toBe("https://caldav.example.com/1/a.ics");
  expect(ok("https://p42-caldav.example.com:443/1/a.ics"), "the default port, spelled out").toBe("https://p42-caldav.example.com/1/a.ics");
  expect(ok("/1/calendars/home/a.ics"), "a path alone is on the calendar's server").toBe("https://p42-caldav.example.com/1/calendars/home/a.ics");
  for (const bad of [
    "https://example.com/a.ics",
    "http://p42-caldav.example.com/1/a.ics",
    "https://p42-caldav.example.com:8443/1/a.ics",
    "https://p42-caldav.example.com@example.org/a.ics",
    "https://p42-caldav.example.com.example.org/a.ics",
    "//example.org/a.ics",
    "\\\\example.org\\a.ics",
    "file:///etc/hosts",
    "data:text/plain,x",
  ]) expect(() => ok(bad), bad).toThrow();
});
