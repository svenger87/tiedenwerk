import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { hasServiceKey } from "./helpers/service-key";
import { allowNewFamilies, lanPeer } from "./helpers/test-peer";
import { createAdminClient } from "../src/lib/db/server";
import { SESSION_COOKIE } from "../src/lib/session";
import { saveCaldavCredentials } from "../src/lib/caldav-credentials";
import { POST as createFamily } from "../src/app/api/session/create/route";
import { POST as pinRoute } from "../src/app/api/pin/route";
import { POST as discover } from "../src/app/api/caldav/discover/route";
import { DELETE as deleteFamily } from "../src/app/api/family/route";

/**
 * Against a real database, in process with real session cookies:
 *
 * - DELETE /api/family asks for the settings PIN when the family has one, and
 *   is as before when it has none;
 * - POST /api/caldav/discover contacts a server only with a password that came
 *   with the request.
 *
 * Needs KINBOARD_SERVICE_ROLE_KEY and POSTGREST_URL (or SUPABASE_URL);
 * skipped without. Families and devices are `claude-server-pin-*`, deleted
 * afterwards.
 */

const HAS_STACK = hasServiceKey() && !!(process.env.POSTGREST_URL || process.env.SUPABASE_URL);
test.skip(!HAS_STACK, "needs KINBOARD_SERVICE_ROLE_KEY and POSTGREST_URL for a running stack");
allowNewFamilies();
test.describe.configure({ mode: "serial" });

const P = `claude-server-pin-${Date.now()}`;
const PIN = "4711";

interface Household {
  id: string;
  name: string;
  cookie: string;
}
let db: any;
const made: string[] = [];

function req(path: string, method: string, body: unknown, cookie?: string): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      ...lanPeer("10.98"),
      ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}),
    },
  });
}

async function household(suffix: string): Promise<Household> {
  const name = `${P}-${suffix}`;
  const res = await createFamily(req("/api/session/create", "POST", { familyName: name, deviceName: name, hardwareId: name }));
  const json = await res.json();
  if (json.family?.id) made.push(json.family.id);
  expect(res.status, JSON.stringify(json)).toBe(200);
  return { id: json.family.id, name, cookie: res.cookies.get(SESSION_COOKIE)!.value };
}

const pin = (h: Household, action: "set" | "verify", value: string) =>
  pinRoute(req("/api/pin", "POST", { family_id: h.id, action, pin: value }, h.cookie));
const remove = (h: Household, cookie = h.cookie, name = h.name) =>
  deleteFamily(req("/api/family", "DELETE", { family_id: h.id, confirm_name: name }, cookie));

async function exists(id: string): Promise<boolean> {
  const { data } = await db.from("families").select("id").eq("id", id).maybeSingle();
  return !!data;
}

test.beforeAll(() => {
  db = createAdminClient();
});

test.afterAll(async () => {
  if (!db) return;
  for (const id of made) await db.rpc("delete_family", { p_family_id: id });
  const { count } = await db.from("families").select("id", { count: "exact", head: true }).like("name", `${P}-%`);
  expect(count).toBe(0);
});

test("a family without a PIN is deleted by its name, as before", async () => {
  const h = await household("none");
  const wrongName = await remove(h, h.cookie, "something else");
  expect(wrongName.status).toBe(400);
  expect(await exists(h.id)).toBe(true);
  const res = await remove(h);
  expect(res.status, await res.clone().text()).toBe(200);
  expect(await exists(h.id)).toBe(false);
});

test("a family with a PIN is deleted only once the PIN was entered on that device", async () => {
  const h = await household("pin");
  const other = await household("other");
  expect((await pin(h, "set", PIN)).status).toBe(200);
  await db.from("device_sessions").update({ settings_unlocked_until: null }).eq("family_id", h.id);

  // Another family's session is told nothing about the PIN.
  expect((await remove(h, other.cookie)).status).toBe(401);

  // Before the name is even looked at.
  for (const name of [h.name, "something else"]) {
    const locked = await remove(h, h.cookie, name);
    expect(locked.status, name).toBe(403);
    expect(await locked.json(), name).toEqual({ error: "pin_required" });
  }
  expect((await (await pin(h, "verify", "0000")).json()).valid).toBe(false);
  expect((await remove(h)).status).toBe(403);
  expect(await exists(h.id)).toBe(true);

  expect((await (await pin(h, "verify", PIN)).json()).valid).toBe(true);
  const res = await remove(h);
  expect(res.status, await res.clone().text()).toBe(200);
  expect(await exists(h.id)).toBe(false);
  expect(await exists(other.id)).toBe(true);
});

test.describe("looking up a CalDAV server's calendars", () => {
  let server: Server;
  let origin = "";
  let requests = 0;

  test.beforeAll(async () => {
    server = createServer((_req, res) => {
      requests++;
      res.writeHead(401).end();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  test.afterAll(() => new Promise<void>((done) => server.close(() => done())));

  test("needs the password in the request, whatever is stored", async () => {
    const h = await household("dav");
    const { data: calendar, error } = await db.from("calendars")
      .insert({ family_id: h.id, name: "claude-dav", color: "#112233", caldav_url: `${origin}cal/`, caldav_server_url: origin })
      .select("id").single();
    expect(error).toBeNull();
    await saveCaldavCredentials(h.id, calendar.id, { username: "claude", password: "claude-dummy" });

    const body = { family_id: h.id, server_url: origin, username: "claude" };
    const without = await discover(req("/api/caldav/discover", "POST", { ...body, calendar_id: calendar.id }, h.cookie));
    expect(without.status).toBe(400);
    expect(requests).toBe(0);

    // With one, the server is asked: the listener is reachable, and the 0 above means something.
    const typed = await discover(req("/api/caldav/discover", "POST", { ...body, password: "typed" }, h.cookie));
    expect(await typed.json()).toMatchObject({ ok: false, reason: "auth" });
    expect(requests).toBeGreaterThan(0);
  });
});
