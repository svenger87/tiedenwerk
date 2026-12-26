import { test, expect } from "@playwright/test";
import { NextRequest } from "next/server";
import { POST as saveCalendars } from "../src/app/api/google/calendars/route";
import { POST as syncNow } from "../src/app/api/google/sync/route";
import { POST as scheduledSync } from "../src/app/api/cron/google-sync/route";
import { STUB_DB_ORIGIN, STUB_FAMILY, installRouteDbStub, routeDbAnswer, rows, stubCookie } from "./helpers/route-db-stub";

/**
 * "Not synced: Schule" is answered by unticking Schule. The message has to go
 * with it: unticking starts no sync, and with nothing ticked no sync gets as
 * far as writing a new status, so it stood there for good.
 *
 * The routes run in process against a stand-in database that keeps the setting.
 */

installRouteDbStub();

const realFetch = globalThis.fetch;
const CRON_SECRET = "claude-untick-cron-secret";
const cronBefore = process.env.CRON_SECRET;
let writes = 0;
type Setting = Record<string, unknown>;
const stored = () => rows.settings[0].value as Setting;

test.beforeEach(() => {
  writes = 0;
  process.env.CRON_SECRET = CRON_SECRET;
  rows.settings.push({
    family_id: STUB_FAMILY, key: "google_calendar",
    value: {
      auto_sync: true, enabled_calendars: ["school@g", "club@g"], last_sync: "2026-12-01T00:00:00.000Z",
      failed_calendars: [{ id: "school@g", name: "Schule", reason: "Not Found" }],
      auto_sync_error: "Could not sync \"Schule\" (Not Found)",
    },
  });
  rows.integration_secrets.push({ family_id: STUB_FAMILY, key: "google_calendar", value: { access_token: "stub" } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.origin === STUB_DB_ORIGIN && url.pathname.endsWith("/settings")) {
      if ((init?.method ?? "GET") === "PATCH") {
        writes++;
        rows.settings[0].value = JSON.parse(String(init?.body)).value;
        return new Response(null, { status: 204 });
      }
      const found = rows.settings.map((r) => ({ family_id: r.family_id, value: r.value }));
      const single = new Headers(init?.headers).get("accept")?.includes("vnd.pgrst.object");
      return new Response(JSON.stringify(single ? found[0] : found), { status: 200, headers: { "content-type": "application/json" } });
    }
    return routeDbAnswer(input, init) ?? new Response("{}", { status: 404 });
  }) as typeof fetch;
});

test.afterEach(() => {
  globalThis.fetch = realFetch;
  if (cronBefore === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = cronBefore;
});

const post = (path: string, body: Setting, headers: Record<string, string> = { cookie: stubCookie }) =>
  new NextRequest(`http://localhost${path}`, {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers },
  });
const tick = (enabled: string[]) =>
  saveCalendars(post("/api/google/calendars", { family_id: STUB_FAMILY, enabled_calendars: enabled }));

for (const [what, left] of [["another stays ticked", ["club@g"]], ["it was the last one", []]] as const) {
  test(`unticking the failing calendar clears its message: ${what}`, async () => {
    expect((await tick([...left])).status).toBe(200);
    expect(stored()).toMatchObject({ enabled_calendars: left, failed_calendars: [], auto_sync_error: null, last_sync: "2026-12-01T00:00:00.000Z" });
  });
}

test("unticking the other one keeps it", async () => {
  expect((await tick(["school@g"])).status).toBe(200);
  expect(stored()).toMatchObject({ failed_calendars: [{ name: "Schule" }], auto_sync_error: "Could not sync \"Schule\" (Not Found)" });
});

test("with nothing ticked, both syncs clear a message left over, once", async () => {
  const runs = {
    button: () => syncNow(post("/api/google/sync", { family_id: STUB_FAMILY })),
    schedule: () => scheduledSync(post("/api/cron/google-sync", {}, { authorization: `Bearer ${CRON_SECRET}` })),
  };
  for (const [name, run] of Object.entries(runs)) {
    rows.settings[0].value = { ...stored(), enabled_calendars: [], auto_sync_error: "Could not sync \"Schule\" (Not Found)", failed_calendars: [{ id: "school@g", name: "Schule", reason: "Not Found" }] };
    writes = 0;
    expect((await run()).status, name).toBe(200);
    expect(stored(), name).toMatchObject({ failed_calendars: [], auto_sync_error: null });
    await run();
    expect(writes, `${name}: a second run has nothing to write`).toBe(1);
  }
});
