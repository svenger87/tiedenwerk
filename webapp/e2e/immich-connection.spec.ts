import { test, expect } from "@playwright/test";
import { NextRequest } from "next/server";
import { GET as albumsGet } from "../src/app/api/immich/albums/route";
import { POST as testPost } from "../src/app/api/immich/test/route";
import { STUB_FAMILY, installRouteDbStub, routeDbAnswer, rows, stubCookie } from "./helpers/route-db-stub";

/**
 * Connecting Immich: the server tests the address and the key, with the
 * request it will make later, and says which of them is wrong. The test used
 * to be the browser's, against an address Immich answers whatever the key.
 *
 * Runs in process against a stand-in database and a stand-in Immich.
 */
installRouteDbStub();

const IMMICH = "http://immich.connection.invalid:2283";
const realFetch = globalThis.fetch;
let answer: () => Response;
let asked: { url: string; key: string | null }[] = [];

const ALBUM = { id: "a1", albumName: "2026-12", albumThumbnailAssetId: null, assetCount: 3, shared: false, ownerId: "x" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test.beforeEach(() => {
  asked = [];
  answer = () => json([ALBUM]);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const db = routeDbAnswer(input, init);
    if (db) return db;
    asked.push({ url: String(input instanceof Request ? input.url : input), key: new Headers(init?.headers).get("x-api-key") });
    return answer();
  }) as typeof fetch;
});
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

const connect = (body: Record<string, unknown> = {}, cookie: string | null = stubCookie) =>
  testPost(
    new NextRequest("http://localhost/api/immich/test", {
      method: "POST",
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify({ family_id: STUB_FAMILY, url: IMMICH, api_key: "typed-key", ...body }),
    }),
  );

const FAILURES: [what: string, answer: () => Response, reason: string][] = [
  ["the key is refused", () => json({ message: "Invalid API key" }, 401), "wrong_key"],
  ["the key may not read albums", () => json({ message: "Missing required permission: album.read" }, 403), "no_permission"],
  ["another web server's page", () => new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } }), "not_immich"],
  ["another API", () => json({ status: "ok" }), "not_immich"],
  ["/api typed twice", () => json({ message: "Cannot GET /api/api/albums" }, 404), "not_immich"],
  ["Immich is starting", () => new Response("Bad gateway", { status: 502 }), "unreachable"],
  [
    "nothing answers",
    () => {
      throw new TypeError("fetch failed");
    },
    "unreachable",
  ],
];

test("a working address and key: the albums are asked for with that key", async () => {
  const res = await connect();
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true, albumCount: 1 });
  expect(asked).toEqual([{ url: `${IMMICH}/api/albums`, key: "typed-key" }]);
});

for (const [what, reply, reason] of FAILURES) {
  test(`${what}: ${reason}, when connecting and when reading the albums later`, async () => {
    answer = reply;
    expect(await (await connect()).json()).toEqual({ ok: false, reason });

    rows.settings.push({ family_id: STUB_FAMILY, key: "immich", value: { url: IMMICH, api_key: "stored-key" } });
    const res = await albumsGet(
      new NextRequest(`http://localhost/api/immich/albums?family_id=${STUB_FAMILY}`, { headers: { cookie: stubCookie } }),
    );
    // Not 401: that is this route's "not connected", which reads as no albums.
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ reason });
  });
}

test("something that is no web address is not asked", async () => {
  for (const url of ["immich.local:2283", "file:///etc/hostname", "http://"]) {
    expect(await (await connect({ url })).json(), url).toEqual({ ok: false, reason: "not_immich" });
  }
  expect(asked).toEqual([]);
});

test("a key no request can carry is a wrong key, and nothing is asked", async () => {
  expect(await (await connect({ api_key: "abc…" })).json()).toEqual({ ok: false, reason: "wrong_key" });
  expect(asked).toEqual([]);
});

test("only for a signed-in screen of this family, and behind the settings PIN", async () => {
  expect((await connect({}, null)).status).toBe(401);
  expect((await connect({ family_id: "c1a0de00-5e55-4000-8000-00000000beef" })).status).toBe(401);
  expect((await connect({ api_key: "" })).status).toBe(400);
  rows.integration_secrets.push({ family_id: STUB_FAMILY, key: "settings_pin", value: { pin: "1234" } });
  const locked = await connect();
  expect(locked.status).toBe(403);
  expect(await locked.json()).toEqual({ error: "pin_required" });
  expect(asked).toEqual([]);
});
