import { expect, test } from "@playwright/test";
import { NextRequest } from "next/server";
import { POST as testFeed } from "../src/app/api/calendar/test-ics/route";
import { POST as testDlna } from "../src/app/api/dlna/test/route";
import { POST as testHomeAssistant } from "../src/app/api/homeassistant/route";
import { fetchIcsCalendar } from "../src/lib/ics-fetcher";
import { SESSION_ROW, STUB_FAMILY, installRouteDbStub, routeDbAnswer, rows, stubCookie } from "./helpers/route-db-stub";

/**
 * The three tests of an address before it is saved (a calendar feed, a DLNA
 * server, Home Assistant): behind the settings PIN, a handful a minute, fine
 * with an address on the home network, and answering whether it works, not
 * what the address said.
 *
 * The handlers run in process, on a stub session and a stub upstream.
 */
installRouteDbStub();

const CALENDAR = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR";
const DESCRIPTION = `<root xmlns="urn:schemas-upnp-org:device-1-0"><device><friendlyName>claude-nas</friendlyName><serviceList><service>
  <serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType><controlURL>/ctl</controlURL></service></serviceList></device></root>`;

const real = { fetch: globalThis.fetch, warn: console.warn, error: console.error };
let answer: () => Response;
let asked: string[] = [];
let logged = "";

test.beforeAll(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const db = routeDbAnswer(input, init);
    if (db) return db;
    asked.push(String(input));
    return answer();
  }) as typeof fetch;
  console.warn = console.error = (...args: unknown[]) => { logged += args.map(String).join(" ") + "\n"; };
});
test.afterAll(() => {
  globalThis.fetch = real.fetch;
  console.warn = real.warn;
  console.error = real.error;
});

// Its own family per test: the limit counts per family, in this process.
let n = 0;
test.beforeEach(() => {
  SESSION_ROW.family_id = `c1a0de00-5e55-4000-8000-0000000fb${String(++n).padStart(3, "0")}`;
  asked = [];
  logged = "";
});
test.afterEach(() => {
  SESSION_ROW.family_id = STUB_FAMILY;
});

const post = (body: unknown) =>
  new NextRequest("http://localhost/api/test", { method: "POST", body: JSON.stringify(body), headers: { cookie: stubCookie } });

const ROUTES = [
  { name: "feed", works: () => new Response(CALENDAR), call: (host: string) => testFeed(post({ url: `http://${host}/cal.ics` })) },
  { name: "DLNA", works: () => new Response(DESCRIPTION), call: (host: string) => testDlna(post({ family_id: SESSION_ROW.family_id, description_url: `http://${host}/desc.xml` })) },
  { name: "Home Assistant", works: () => Response.json({ location_name: "claude", version: "1" }), call: (host: string) => testHomeAssistant(post({ url: `http://${host}`, access_token: "claude-token" })) },
];

for (const { name, works, call } of ROUTES) {
  test.describe(name, () => {
    test("an address on the home network is tested", async () => {
      answer = works;
      const res = await call("192.168.178.20");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok ?? body.success).toBe(true);
      expect(asked).toHaveLength(1);
    });

    test("a family with a PIN is asked for it first", async () => {
      answer = works;
      rows.integration_secrets = [{ family_id: SESSION_ROW.family_id, key: "settings_pin", value: { pin: "1234" } }];
      const res = await call("192.168.178.20");
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "pin_required" });
      expect(asked).toEqual([]);
    });

    test("the twenty-first test within a minute waits", async () => {
      answer = works;
      for (let i = 0; i < 20; i++) expect((await call("192.168.178.20")).status).toBe(200);
      expect((await call("192.168.178.20")).status).toBe(429);
      expect(asked).toHaveLength(20);
    });

    test("a link-local address is refused", async () => {
      answer = works;
      const body = await (await call("169.254.169.254")).json();
      expect(body.ok ?? body.success ?? false).toBe(false);
      expect(asked).toEqual([]);
    });

    test("a failure does not repeat what the address answered", async () => {
      const answers: string[] = [];
      for (const upstream of [() => new Response("claude-inner-page", { headers: { "content-type": "text/claude" } }), () => new Response("claude-inner-page", { status: 418 })]) {
        answer = upstream;
        const res = await call("192.168.178.20");
        answers.push(`${res.status} ${await res.text()}`);
      }
      for (const text of answers) expect(text).not.toMatch(/claude-|text\/claude|418/);
    });
  });
}

test("a wrong Home Assistant token is still told apart", async () => {
  answer = () => new Response(null, { status: 401 });
  expect((await ROUTES[2].call("192.168.178.20")).status).toBe(401);
});

test("the server's own address: refused for a feed with its reason, tested for a device beside a host-networked server", async () => {
  answer = ROUTES[0].works;
  expect(await (await ROUTES[0].call("127.0.0.1:3010")).json()).toEqual({ ok: false, reason: "own_address" });
  expect(asked).toEqual([]);
  answer = ROUTES[2].works;
  expect((await ROUTES[2].call("127.0.0.1:8123")).status).toBe(200);
});

test("the sync reads a feed the same way, and the preview of a wrong page is in the log only", async () => {
  await expect(fetchIcsCalendar("webcal://127.0.0.1/cal.ics")).rejects.toThrow(/Refusing to fetch/);
  expect(asked).toEqual([]);
  answer = () => new Response("<html>claude-login");
  const error = await fetchIcsCalendar("http://192.168.178.20/cal.ics").then(() => null, (e: Error) => e);
  expect(error?.message).toContain("not an iCalendar document");
  expect(error?.message).not.toContain("claude-login");
  expect(logged).toContain("claude-login");
});
