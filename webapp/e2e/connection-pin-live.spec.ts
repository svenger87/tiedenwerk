import { test, expect } from "@playwright/test";
import { hasServiceKey } from "./helpers/service-key";
import { allowNewFamilies, lanPeer } from "./helpers/test-peer";
import { NextRequest } from "next/server";
import { createAdminClient } from "../src/lib/db/server";
import { SESSION_COOKIE } from "../src/lib/session";
import { POST as createFamily } from "../src/app/api/session/create/route";
import { POST as joinFamily } from "../src/app/api/session/join/route";
import { GET as sessionToken } from "../src/app/api/session/token/route";
import { POST as pinRoute } from "../src/app/api/pin/route";
import { GET as readFeed, POST as feedLink, DELETE as feedOff } from "../src/app/api/calendar/feed/route";
import { POST as addCaldav, PATCH as editCaldav, DELETE as removeCaldav } from "../src/app/api/caldav/calendars/route";
import { POST as bringAuth } from "../src/app/api/bring/auth/route";
import { GET as googleAuth } from "../src/app/api/google/auth/route";
import { GET as googleCallback } from "../src/app/api/google/callback/route";
import { POST as googleCalendars } from "../src/app/api/google/calendars/route";
import { DELETE as removeDevice } from "../src/app/api/devices/[id]/route";
import { POST as rotateJoinCode } from "../src/app/api/family/join-code/route";
import { GET as restGet } from "../src/app/rest/v1/[...path]/route";

/**
 * Against a real database, in process with real session cookies:
 *
 * - connecting and changing the calendar feed, CalDAV, Google and Bring! ask
 *   for the settings PIN, as the same settings do through /api/settings, and
 *   nothing is asked while the family has none (the setup wizard);
 * - the feed link can be shown again, keeps working when it is, and can be
 *   replaced or switched off;
 * - removing a device, or a new join code, ends the database token the device
 *   already had.
 *
 * Needs KINBOARD_SERVICE_ROLE_KEY, POSTGREST_URL and, for the last part,
 * JWT_SECRET. The family and its devices are `claude-connection-pin-*`,
 * deleted afterwards.
 */

const HAS_STACK = hasServiceKey() && !!(process.env.POSTGREST_URL || process.env.SUPABASE_URL);
test.skip(!HAS_STACK, "needs KINBOARD_SERVICE_ROLE_KEY and POSTGREST_URL for a running stack");
allowNewFamilies();
test.describe.configure({ mode: "serial" });

const P = `claude-connection-pin-${Date.now()}`;
const PIN = "4711";
interface Screen {
  device: string;
  cookie: string;
}
let db: any;
let familyId = "";
let parent: Screen;
let phone: Screen;
let tablet: Screen;

function req(path: string, init: { method?: string; body?: unknown; cookie?: string; bearer?: string } = {}): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, {
    method: init.method ?? "GET",
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    headers: {
      "content-type": "application/json",
      ...lanPeer("10.98"),
      ...(init.cookie ? { cookie: `${SESSION_COOKIE}=${init.cookie}` } : {}),
      ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}),
    },
  });
}
const post = (path: string, who: Screen, body: unknown, method = "POST") => req(path, { method, body, cookie: who.cookie });

const joinCode = async (): Promise<string> =>
  (await db.from("families").select("join_code").eq("id", familyId).single()).data.join_code;
async function join(name: string): Promise<Screen> {
  const res = await joinFamily(
    req("/api/session/join", { method: "POST", body: { joinCode: await joinCode(), deviceName: name, hardwareId: name } }),
  );
  const json = await res.json();
  expect(res.status, JSON.stringify(json.error)).toBe(200);
  return { device: json.device.id, cookie: res.cookies.get(SESSION_COOKIE)!.value };
}
const pin = (who: Screen, action: "set" | "verify") =>
  pinRoute(post("/api/pin", who, { family_id: familyId, action, pin: PIN }));
const lockAll = () => db.from("device_sessions").update({ settings_unlocked_until: null }).eq("family_id", familyId);

const feed = (who: Screen, body: Record<string, unknown> = {}) =>
  feedLink(post("/api/calendar/feed", who, { family_id: familyId, ...body }));
const follow = async (url: string) => {
  const { pathname, search } = new URL(url);
  return (await readFeed(req(pathname + search))).status;
};

test.beforeAll(async () => {
  test.setTimeout(60_000);
  db = createAdminClient();
  const name = `${P}-parent`;
  const res = await createFamily(
    req("/api/session/create", { method: "POST", body: { familyName: P, deviceName: name, hardwareId: name } }),
  );
  const json = await res.json();
  familyId = json.family?.id ?? "";
  expect(res.status, JSON.stringify(json.error)).toBe(200);
  parent = { device: json.device.id, cookie: res.cookies.get(SESSION_COOKIE)!.value };
  phone = await join(`${P}-phone`);
  tablet = await join(`${P}-tablet`);
});

test.afterAll(async () => {
  if (!db || !familyId) return;
  await db.from("families").delete().eq("id", familyId).eq("name", P);
  await db.from("devices").delete().like("hardware_id", `${P}-%`);
  const { count } = await db.from("families").select("id", { count: "exact", head: true }).eq("name", P);
  expect(count).toBe(0);
});

/** Each connection route, called with a body it turns down for a reason of its own once the PIN is out of the way. */
const CONNECTIONS: Record<string, (who: Screen) => Promise<Response>> = {
  "CalDAV: add": (who) => addCaldav(post("/api/caldav/calendars", who, { family_id: familyId })),
  "CalDAV: edit": (who) => editCaldav(post("/api/caldav/calendars", who, { family_id: familyId }, "PATCH")),
  "CalDAV: remove": (who) => removeCaldav(post("/api/caldav/calendars", who, { family_id: familyId }, "DELETE")),
  "Bring!: connect": (who) => bringAuth(post("/api/bring/auth", who, { family_id: familyId })),
  "Google: calendars": (who) => googleCalendars(post("/api/google/calendars", who, { family_id: familyId })),
};
const googlePages: Record<string, (who: Screen) => Promise<Response>> = {
  "Google: start": (who) => googleAuth(req("/api/google/auth", { cookie: who.cookie })),
  "Google: callback": (who) => googleCallback(req("/api/google/callback", { cookie: who.cookie })),
};

test("no PIN yet: every connection can be made, as during setup", async () => {
  for (const [name, call] of Object.entries(CONNECTIONS)) expect((await call(phone)).status, name).toBe(400);
  for (const [name, call] of Object.entries(googlePages)) {
    expect((await call(phone)).headers.get("location") ?? "", name).not.toContain("pin_required");
  }
  const made = await feed(phone);
  expect(made.status).toBe(200);
  expect(await follow((await made.json()).url)).toBe(200);
});

test("with a PIN: refused until it is entered on that device", async () => {
  expect((await pin(parent, "set")).status).toBe(200);
  await lockAll();
  const token = async () =>
    (await db.from("integration_secrets").select("value").eq("family_id", familyId).eq("key", "calendar_feed").single()).data
      .value.token;
  const stored = await token();

  const all = {
    ...CONNECTIONS,
    "feed: new link": (who: Screen) => feed(who),
    "feed: show link": (who: Screen) => feed(who, { show: true }),
    "feed: off": (who: Screen) => feedOff(post("/api/calendar/feed", who, {}, "DELETE")),
  };
  for (const [name, call] of Object.entries(all)) {
    const res = await call(phone);
    expect(res.status, name).toBe(403);
    expect(await res.json(), name).toEqual({ error: "pin_required" });
  }
  for (const [name, call] of Object.entries(googlePages)) {
    const res = await call(phone);
    expect(res.status, name).toBe(307);
    expect(res.headers.get("location"), name).toContain("/settings/google?error=pin_required");
  }
  expect(await token()).toBe(stored);

  expect((await pin(phone, "verify")).status).toBe(200);
  for (const [name, call] of Object.entries(CONNECTIONS)) expect((await call(phone)).status, name).toBe(400);
});

test("the feed link: shown again it is the same one, a new one replaces it, off is off", async () => {
  expect((await pin(parent, "verify")).status).toBe(200);
  const first = (await (await feed(parent)).json()).url as string;
  // A second phone gets the link the first one uses, and the first keeps working.
  const shown = await feed(parent, { show: true });
  expect((await shown.json()).url).toBe(first);
  expect(await follow(first)).toBe(200);

  const second = (await (await feed(parent)).json()).url as string;
  expect(second).not.toBe(first);
  expect(await follow(first)).toBe(401);
  expect(await follow(second)).toBe(200);

  expect((await feedOff(post("/api/calendar/feed", parent, {}, "DELETE"))).status).toBe(200);
  expect(await follow(second)).toBe(401);
  // Asking for a link that isn't there doesn't make one.
  expect((await feed(parent, { show: true })).status).toBe(404);
});

test.describe("the database token a device already has", () => {
  test.skip(!process.env.JWT_SECRET, "needs JWT_SECRET, the one PostgREST verifies with");

  const tokenOf = async (who: Screen): Promise<string | null> =>
    (await (await sessionToken(req("/api/session/token", { cookie: who.cookie }))).json()).token;
  const readFamily = async (bearer: string) => {
    const res = await restGet(req("/rest/v1/families?select=id", { bearer }), {
      params: Promise.resolve({ path: ["families"] }),
    });
    return { status: res.status, rows: res.status === 200 ? ((await res.json()) as unknown[]).length : 0 };
  };

  test("stops working when the device is removed", async () => {
    const [mine, theirs] = [(await tokenOf(parent))!, (await tokenOf(phone))!];
    expect(await readFamily(theirs)).toEqual({ status: 200, rows: 1 });
    expect((await pin(parent, "verify")).status).toBe(200);
    const removed = await removeDevice(req(`/api/devices/${phone.device}`, { method: "DELETE", cookie: parent.cookie }), {
      params: Promise.resolve({ id: phone.device }),
    });
    expect(removed.status).toBe(200);
    expect((await readFamily(theirs)).status).toBe(401);
    expect(await tokenOf(phone)).toBeNull();
    expect(await readFamily(mine)).toEqual({ status: 200, rows: 1 });
  });

  test("stops working with a new join code, except on the device that made it; joining again works", async () => {
    const [mine, theirs] = [(await tokenOf(parent))!, (await tokenOf(tablet))!];
    expect((await pin(parent, "verify")).status).toBe(200);
    expect((await rotateJoinCode(post("/api/family/join-code", parent, {}))).status).toBe(200);
    expect((await readFamily(theirs)).status).toBe(401);
    expect(await readFamily(mine)).toEqual({ status: 200, rows: 1 });

    // A token counts in whole seconds; nobody types a code within one.
    await new Promise((r) => setTimeout(r, 1_100));
    const again = await join(`${P}-tablet`);
    expect(again.device).toBe(tablet.device);
    expect(await readFamily((await tokenOf(again))!)).toEqual({ status: 200, rows: 1 });
  });
});
