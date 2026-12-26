import { test, expect } from "@playwright/test";
import { google } from "../src/lib/google-apis";
import { NextRequest } from "next/server";
import { STUB_FAMILY_ID, stubSessionAnswer, stubSessionCookie, withStubSession } from "./helpers/stub-session";
import { GET as authRoute } from "../src/app/api/google/auth/route";
import { GET as callbackRoute } from "../src/app/api/google/callback/route";

/**
 * Connecting Google from the first-run wizard used to end in Settings →
 * Google Calendar, whatever had been started. The start now travels through
 * Google in the OAuth state, as a word from a fixed list, and the callback
 * leads back there. Both routes run in process; Google is a stub.
 */

withStubSession();
const ENV = { GOOGLE_CLIENT_ID: "stub-client", GOOGLE_CLIENT_SECRET: "stub-secret" };
const envBefore: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
// The Google client brings its own HTTP client, so it is stubbed at its methods.
const client = google.auth.OAuth2.prototype as unknown as Record<"getToken" | "request", unknown>;
const realClient = { getToken: client.getToken, request: client.request };
/** What the callback wrote to the settings table, newest last. */
let saved: { key?: string; value?: Record<string, unknown> }[] = [];
/** The family's stored google_calendar setting. */
let stored: Record<string, unknown> | null = null;
/** Whether the family has a settings PIN; this session has not entered it. */
let pinSet = false;

test.beforeAll(() => {
  for (const [k, v] of Object.entries(ENV)) {
    envBefore[k] = process.env[k];
    process.env[k] = v;
  }
});
test.afterAll(() => {
  for (const k of Object.keys(ENV)) {
    if (envBefore[k] === undefined) delete process.env[k];
    else process.env[k] = envBefore[k];
  }
});
test.beforeEach(() => {
  saved = [];
  stored = null;
  pinSet = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.pathname.endsWith("/settings") && url.hostname.endsWith(".invalid")) {
      if (method === "GET") {
        const rows = stored && url.searchParams.get("key") === "eq.google_calendar" ? [{ value: stored }] : [];
        return Response.json(rows);
      }
      saved.push(JSON.parse(String(init?.body)));
    }
    if (url.pathname.endsWith("/integration_secrets") && method === "GET" && url.searchParams.get("key") === "eq.settings_pin") {
      return Response.json(pinSet ? [{ value: { pin: "4711" } }] : []);
    }
    const answer = stubSessionAnswer(input, init);
    if (answer) return answer;
    throw new Error(`unexpected request to ${url.hostname}`);
  }) as typeof fetch;
  client.getToken = async () => ({ tokens: { access_token: "at", refresh_token: "rt", token_type: "Bearer", scope: "calendar" } });
  client.request = async () => ({ data: { email: "someone@example.org" } });
});
test.afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(client, realClient);
});

const get = (path: string) => new NextRequest(`http://localhost:3000${path}`, { headers: { cookie: stubSessionCookie } });

async function stateFor(from: string): Promise<string> {
  const res = await authRoute(get(`/api/google/auth?family_id=${STUB_FAMILY_ID}${from}`));
  const google = new URL(res.headers.get("location")!);
  expect(google.hostname).toBe("accounts.google.com");
  return google.searchParams.get("state")!;
}
async function backTo(query: Record<string, string>): Promise<string> {
  const res = await callbackRoute(get(`/api/google/callback?${new URLSearchParams(query)}`));
  const to = new URL(res.headers.get("location")!);
  expect(to.origin).toBe("http://localhost:3000");
  return to.pathname + to.search;
}
const savedGoogle = () => saved.filter((s) => s.key === "google_calendar").at(-1)?.value;

test("started in the wizard: back in the wizard, connected and keeping itself up to date", async () => {
  const state = await stateFor("&from=setup");
  expect(await backTo({ code: "c", state })).toBe("/setup/calendar?success=true");
  expect(savedGoogle()).toMatchObject({ auto_sync: true, email: "someone@example.org" });
});

test("cancelled at Google: back in the wizard too", async () => {
  const state = await stateFor("&from=setup");
  expect(await backTo({ error: "access_denied", state })).toBe("/setup/calendar?error=access_denied");
});

test("a PIN not entered on this device: refused before and after Google, back where it started", async () => {
  const state = await stateFor("&from=setup");
  pinSet = true;
  const start = async (from: string) =>
    (await authRoute(get(`/api/google/auth?family_id=${STUB_FAMILY_ID}${from}`))).headers.get("location");
  expect(await start("&from=setup")).toBe("http://localhost:3000/setup/calendar?error=pin_required");
  expect(await start("")).toBe("http://localhost:3000/settings/google?error=pin_required");
  expect(await backTo({ code: "c", state })).toBe("/setup/calendar?error=pin_required");
  expect(savedGoogle()).toBeUndefined();
});

test("started in Settings: back in Settings, and a first connection keeps itself up to date there too", async () => {
  const state = await stateFor("");
  expect(await backTo({ code: "c", state })).toBe("/settings/google?success=true");
  expect(savedGoogle()).toMatchObject({ auto_sync: true });
});

test("automatic sync switched off before stays off when reconnecting from the wizard", async () => {
  stored = { auto_sync: false };
  expect(await backTo({ code: "c", state: await stateFor("&from=setup") })).toBe("/setup/calendar?success=true");
  expect(savedGoogle()).toMatchObject({ auto_sync: false });
});

test("anything else named as the start leads to Settings, never to an address", async () => {
  for (const from of ["https://evil.example", "/setup/calendar", "__proto__", "constructor"]) {
    const state = await stateFor(`&from=${encodeURIComponent(from)}`);
    expect(await backTo({ error: "access_denied", state }), from).toBe("/settings/google?error=access_denied");
    const forged = Buffer.from(JSON.stringify({ family_id: STUB_FAMILY_ID, from })).toString("base64");
    expect(await backTo({ error: "access_denied", state: forged }), from).toBe("/settings/google?error=access_denied");
  }
  expect(await backTo({ code: "c", state: "not a state" })).toBe("/settings/google?error=invalid_state");
});
