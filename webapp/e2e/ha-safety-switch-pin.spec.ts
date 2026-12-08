import { test, expect } from "@playwright/test";
import { NextRequest } from "next/server";
import { PUT as settingsPut, DELETE as settingsDelete } from "../src/app/api/settings/route";
import { SESSION_ROW, STUB_DB_ORIGIN, STUB_FAMILY, routeDbAnswer, rows, stubCookie, installRouteDbStub } from "./helpers/route-db-stub";

/**
 * The safety banner's switch (`ha_safety_alerts`) decides whether a smoke,
 * leak, gas or CO detector going off reaches any screen of the family. A
 * child's tablet must not be able to switch that off: like the settings that
 * hold a secret, saving or removing it through /api/settings needs the
 * settings PIN, and it takes `true` or `false` and nothing else.
 *
 * The route runs in process against a stand-in database: one signed-in
 * screen and a PIN set for the family; writes to `settings` are recorded.
 */

installRouteDbStub();

const realFetch = globalThis.fetch;
let writes: Array<{ method: string; url: string; body: unknown }> = [];

test.beforeEach(() => {
  writes = [];
  rows.integration_secrets.push({ family_id: STUB_FAMILY, key: "settings_pin", value: { pin: "1234" } });
  SESSION_ROW.settings_unlocked_until = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.origin === STUB_DB_ORIGIN && url.pathname.endsWith("/settings") && method !== "GET") {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      writes.push({ method, url: url.toString(), body });
      const row = Array.isArray(body) ? body[0] : body;
      return method === "DELETE"
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify(row), { status: 201, headers: { "content-type": "application/json" } });
    }
    return routeDbAnswer(input, init) ?? new Response("{}", { status: 404 });
  }) as typeof fetch;
});

test.afterEach(() => {
  globalThis.fetch = realFetch;
  SESSION_ROW.settings_unlocked_until = null;
});

const unlock = () => {
  SESSION_ROW.settings_unlocked_until = new Date(Date.now() + 10 * 60_000).toISOString();
};

const put = (value: unknown) =>
  settingsPut(
    new NextRequest("http://localhost/api/settings", {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: stubCookie },
      body: JSON.stringify({ family_id: STUB_FAMILY, key: "ha_safety_alerts", value }),
    }),
  );

const remove = () =>
  settingsDelete(
    new NextRequest("http://localhost/api/settings", {
      method: "DELETE",
      headers: { "content-type": "application/json", cookie: stubCookie },
      body: JSON.stringify({ family_id: STUB_FAMILY, key: "ha_safety_alerts" }),
    }),
  );

test("without the PIN, the switch can't be turned off, and its row can't be deleted", async () => {
  const off = await put(false);
  expect(off.status).toBe(403);
  expect(await off.json()).toEqual({ error: "pin_required" });
  const gone = await remove();
  expect(gone.status).toBe(403);
  expect(await gone.json()).toEqual({ error: "pin_required" });
  expect(writes).toEqual([]);
});

test("with the PIN, it saves and deletes", async () => {
  unlock();
  const off = await put(false);
  expect(off.status, await off.clone().text()).toBe(200);
  expect(writes.map((w) => w.method)).toEqual(["POST"]);
  expect(writes[0].body).toMatchObject({ family_id: STUB_FAMILY, key: "ha_safety_alerts", value: false });
  const on = await put(true);
  expect(on.status).toBe(200);
  const gone = await remove();
  expect(gone.status).toBe(200);
  expect(writes.map((w) => w.method)).toEqual(["POST", "POST", "DELETE"]);
});

test("it takes true or false and nothing else", async () => {
  unlock();
  for (const value of ["false", 0, 1, null, {}, [], "off"]) {
    const res = await put(value);
    expect(res.status, JSON.stringify(value)).toBe(400);
  }
  expect(writes).toEqual([]);
});

test("another setting with no secret in it still needs no PIN", async () => {
  const res = await settingsPut(
    new NextRequest("http://localhost/api/settings", {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: stubCookie },
      body: JSON.stringify({ family_id: STUB_FAMILY, key: "creatures_on_home", value: true }),
    }),
  );
  expect(res.status).toBe(200);
});
