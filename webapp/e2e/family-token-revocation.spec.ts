import { test, expect } from "@playwright/test";
import { NextRequest } from "next/server";
import { mintFamilyToken } from "../src/lib/family-jwt";
import { FAMILY_TOKEN_TTL_SECONDS } from "../src/lib/family-token-timing";
import { carriesRevokedToken, revokeDeviceTokens, revokeFamilyTokens } from "../src/lib/family-token-revocation";
import { GET as restGet } from "../src/app/rest/v1/[...path]/route";

/**
 * A family token is good for an hour and PostgREST only checks its signature,
 * so the /rest/v1 forwarder refuses the ones whose device was removed or
 * signed out since. No stack: PostgREST is a stub that counts what reaches it.
 * The routes that record a revocation run against a database in
 * connection-pin-live.spec.ts.
 */

const ENV = ["JWT_SECRET", "POSTGREST_URL"] as const;
const before: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
let reached = 0;

test.beforeAll(() => {
  for (const k of ENV) before[k] = process.env[k];
  process.env.JWT_SECRET = "claude-test-secret";
  process.env.POSTGREST_URL = "http://postgrest.invalid";
});
test.afterAll(() => {
  for (const k of ENV) {
    if (before[k] === undefined) delete process.env[k];
    else process.env[k] = before[k];
  }
});
test.beforeEach(() => {
  reached = 0;
  globalThis.fetch = (async () => {
    reached++;
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

const id = (n: number) => `c1a0de00-70c0-4000-8000-${String(n).padStart(12, "0")}`;
let next = 1;
const NOW = Date.now();
const MIN = 60_000;
const token = (family: string, device: string | null, at = NOW - 5 * MIN) => mintFamilyToken(family, device, at).token;

async function status(jwt: string, scheme = "Bearer"): Promise<number> {
  const res = await restGet(
    new NextRequest("http://localhost:3000/rest/v1/events?select=id", { headers: { authorization: `${scheme} ${jwt}` } }),
    { params: Promise.resolve({ path: ["events"] }) },
  );
  return res.status;
}

test("a removed device's token is refused before it reaches PostgREST; the others go on", async () => {
  const [family, phone, kitchen] = [id(next++), id(next++), id(next++)];
  const lost = token(family, phone);
  expect(await status(lost)).toBe(200);
  revokeDeviceTokens(family, phone, NOW);

  reached = 0;
  // The scheme is not case-sensitive, to PostgREST or here.
  for (const scheme of ["Bearer", "bearer", "BEARER "]) expect(await status(lost, scheme), scheme).toBe(401);
  expect(reached).toBe(0);
  expect(await status(token(family, kitchen))).toBe(200);
});

test("a new join code: everyone's token but the rotating device's, and no other family's", async () => {
  const [family, other, parent, phone] = [id(next++), id(next++), id(next++), id(next++)];
  revokeFamilyTokens(family, parent, NOW);
  expect(await status(token(family, phone))).toBe(401);
  expect(await status(token(family, null))).toBe(401);
  expect(await status(token(family, parent))).toBe(200);
  expect(await status(token(other, phone))).toBe(200);
});

test("a device that joins again keeps its row, and its new token counts", async () => {
  const [family, parent, phone] = [id(next++), id(next++), id(next++)];
  revokeFamilyTokens(family, parent, NOW - 2 * MIN);
  expect(await status(token(family, phone))).toBe(401);
  expect(await status(token(family, phone, NOW))).toBe(200);
});

test("two rotations from different devices: neither brings the other's old tokens back", async () => {
  const [family, a, b] = [id(next++), id(next++), id(next++)];
  const oldOfB = token(family, b, NOW - 5 * MIN);
  revokeFamilyTokens(family, a, NOW - 3 * MIN);
  revokeFamilyTokens(family, b, NOW - 1 * MIN);
  expect(await status(oldOfB)).toBe(401);
  expect(await status(token(family, b, NOW - 2 * MIN))).toBe(200);
});

test("an entry is dropped once every token it refuses has run out", async () => {
  const [family, phone] = [id(next++), id(next++)];
  const headers = new Headers({ authorization: `Bearer ${token(family, phone, NOW - 5 * MIN)}` });
  revokeDeviceTokens(family, phone, NOW);
  expect(carriesRevokedToken(headers)).toBe(true);
  revokeDeviceTokens(id(next++), id(next++), NOW + FAMILY_TOKEN_TTL_SECONDS * 1000 + 1);
  expect(carriesRevokedToken(headers)).toBe(false);
});

test("no token, or one that can't be read, goes on to PostgREST", async () => {
  revokeFamilyTokens(id(next++), null, NOW);
  expect(await status("not-a-jwt")).toBe(200);
  expect(carriesRevokedToken(new Headers())).toBe(false);
});
