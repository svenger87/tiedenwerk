import { test, expect } from "@playwright/test";
import { NextRequest } from "next/server";
import { loginInAddress, moveCameraLogin } from "../src/lib/camera-login";
import { moveCameraLoginsOnce } from "../src/lib/camera-login-sweep";
import { applySentinels, mergeSecrets, resolveSentinels, splitSecrets } from "../src/lib/integration-secrets";
import { connectionsLeftOut } from "../src/lib/backup/reconnect";
import { GET as cameraGet } from "../src/app/api/cameras/route";
import { POST as cameraOffer } from "../src/app/api/cameras/webrtc/route";
import { GET as settingsGet, PUT as settingsPut } from "../src/app/api/settings/route";
import { STUB_FAMILY, installRouteDbStub, routeDbAnswer, rows, stubCookie } from "./helpers/route-db-stub";

/**
 * A camera's password typed into its address is kept where one typed into the
 * password field is: not in what a screen reads, not in a backup, and still
 * handed to go2rtc. That holds for a camera saved before the move existed too.
 */

const KEY = "cameras";
const PW = "S3cr3t-pw";
type Cam = Record<string, any>;
const cam = (over: Cam = {}): Cam => ({
  id: "door", name: "Door", stream_type: "rtsp", stream_url: `rtsp://admin:${PW}@10.0.0.5:554/live?channel=1#backchannel=0`,
  enabled: true, position: 0, created_at: "2026-01-01T00:00:00Z", ...over,
});
const first = (value: unknown): Cam => (value as { cameras: Cam[] }).cameras[0];

test.describe("the login in an address", () => {
  const cases: [string, string, string, string, string][] = [
    ["plain", "rtsp://admin:pw@10.0.0.5:554/live", "rtsp://10.0.0.5:554/live", "admin", "pw"],
    ["percent-encoded", "rtsp://a%40b:p%40ss%25@cam/s", "rtsp://cam/s", "a@b", "p@ss%"],
    ["an @ and a colon as typed", "rtsp://admin:p@s:s@cam/s", "rtsp://cam/s", "admin", "p@s:s"],
    ["a % that is no escape", "rtsp://admin:50%zz%41@cam/s", "rtsp://cam/s", "admin", "50%zzA"],
    ["a slash in the password", "rtsp://admin:pa/ss@10.0.0.5/live", "rtsp://10.0.0.5/live", "admin", "pa/ss"],
    ["an @ in the path stays", "http://u:p@cam/a@b", "http://cam/a@b", "u", "p"],
    ["no user name", "rtsp://:pw@cam/s", "rtsp://cam/s", "", "pw"],
  ];
  for (const [what, typed, address, username, password] of cases) {
    test(what, () => expect(loginInAddress(typed)).toEqual({ address, login: { username, password } }));
  }
  test("an address without a password is left alone", () => {
    for (const a of ["rtsp://10.0.0.5:554/s", "rtsp://admin@cam/s", "rtsp://admin:@cam/s", "http://cam/a:b@c", "/api/cameras/webrtc?src=door", "", undefined]) {
      expect(loginInAddress(a), String(a)).toBeNull();
    }
    const bare = cam({ stream_url: "rtsp://10.0.0.5/s" });
    expect(moveCameraLogin(bare)).toBe(bare);
  });
});

test.describe("where the login goes", () => {
  const fields = { username: "u", password: "p", type: "basic" };
  const bare = "rtsp://10.0.0.5:554/live?channel=1#backchannel=0";

  test("free fields take it", () => {
    expect(moveCameraLogin(cam())).toEqual(cam({ stream_url: bare, auth: { username: "admin", password: PW, type: "digest" } }));
  });
  test("fields nothing else uses are replaced: the stream signed in with the address", () => {
    const moved = moveCameraLogin(cam({ auth: fields }));
    expect(moved.auth).toEqual({ username: "admin", password: PW, type: "basic" });
    expect(moved.stream_auth).toBeUndefined();
  });
  test("fields the snapshot needs stay, and the stream keeps its own login", () => {
    const moved = moveCameraLogin(cam({ auth: fields, snapshot_url: "http://10.0.0.5/snap.jpg" }));
    expect(moved.auth).toEqual(fields);
    expect(moved.stream_auth).toEqual({ username: "admin", password: PW });
    expect(moved.stream_url).toBe(bare);
    // Entered again with the fields' login, it needs none of its own any more.
    expect(moveCameraLogin<Cam>({ ...moved, stream_url: "rtsp://u:p@10.0.0.5/live" }).stream_auth).toBeUndefined();
  });
  test("two rtsp addresses with two logins keep both", () => {
    const moved = moveCameraLogin(cam({ snapshot_url: "rtsp://sub:other@10.0.0.5/sub" }));
    expect(moved.auth).toMatchObject({ username: "admin", password: PW });
    expect(moved.snapshot_auth).toEqual({ username: "sub", password: "other" });
  });
  test("a login without a name gives way to the fields, as it did", () => {
    const moved = moveCameraLogin(cam({ stream_url: "rtsp://:x@10.0.0.5/live", auth: fields }));
    expect(moved.auth).toEqual(fields);
    expect(moved.stream_auth).toBeUndefined();
  });
});

test.describe("saved, read and exported", () => {
  const both = () => ({ cameras: [cam({ auth: { username: "u", password: "field-pw", type: "basic" }, snapshot_url: "http://10.0.0.5/s.jpg" })] });

  test("saving keeps the passwords out of the settings row and gives them back to the server", () => {
    const { publicValue, secretValue } = splitSecrets(KEY, both());
    expect(JSON.stringify(publicValue)).not.toMatch(/S3cr3t-pw|field-pw/);
    const merged = first(mergeSecrets(KEY, publicValue, secretValue));
    expect(merged.auth.password).toBe("field-pw");
    expect(merged.stream_auth).toEqual({ username: "admin", password: PW });
  });
  test("a row saved before is shown without them, and saving it back loses none", () => {
    // As stored by an older version: the field's password apart, the address's not.
    const old = { cameras: [cam({ auth: { username: "u", type: "basic" }, snapshot_url: "http://10.0.0.5/s.jpg" })] };
    const stored = { cameras: { door: { auth: { password: "field-pw" } } } };
    const shown = applySentinels(KEY, old, stored);
    expect(JSON.stringify(shown)).not.toMatch(/S3cr3t-pw|field-pw/);
    const { publicValue, secretValue } = splitSecrets(KEY, resolveSentinels(KEY, shown, mergeSecrets(KEY, old, stored)));
    const merged = first(mergeSecrets(KEY, publicValue, secretValue));
    expect([merged.auth.password, merged.stream_auth.password]).toEqual(["field-pw", PW]);
  });
  test("a backup names the camera as one to connect again", () => {
    expect(connectionsLeftOut({ secrets: [], settings: [{ key: KEY, value: { cameras: [cam()] } }], tokens: [] })).toEqual([KEY]);
  });
});

test.describe("the routes", () => {
  installRouteDbStub();
  const realFetch = globalThis.fetch;
  const goBefore = process.env.GO2RTC_URL;
  /** What go2rtc was asked to open. */
  let sources: string[] = [];
  let writes: { table: string; body: Cam; url: URL }[] = [];

  test.beforeEach(() => {
    process.env.GO2RTC_URL = "http://go2rtc.camera-login.invalid";
    sources = [];
    writes = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const method = init?.method ?? "GET";
      const table = url.pathname.split("/").pop()!;
      if (method === "GET" && table === "settings" && !url.searchParams.has("family_id")) {
        return Response.json(rows.settings.map((r) => ({ ...r, updated_at: "2026-01-01T00:00:00+00:00" })));
      }
      if (method !== "GET" && (table === "settings" || table === "integration_secrets")) {
        const body = JSON.parse(String(init?.body)) as Cam;
        writes.push({ table, body, url });
        const kept = rows[table].filter((r) => r.key !== KEY);
        rows[table] = [...kept, { family_id: STUB_FAMILY, key: KEY, value: body.value }];
        return Response.json({ family_id: STUB_FAMILY, key: KEY, value: body.value }, { status: 201 });
      }
      const db = routeDbAnswer(input, init);
      // `.single()` asks for the row itself.
      if (db && new Headers(init?.headers).get("accept")?.includes("pgrst.object")) return Response.json((await db.json())[0]);
      if (db) return db;
      sources.push(url.searchParams.get("src") ?? "");
      return url.pathname.endsWith("webrtc") ? Response.json({ type: "answer", sdp: "" }) : new Response("jpeg", { headers: { "content-type": "image/jpeg" } });
    }) as typeof fetch;
  });
  test.afterEach(() => {
    globalThis.fetch = realFetch;
    if (goBefore === undefined) delete process.env.GO2RTC_URL;
    else process.env.GO2RTC_URL = goBefore;
  });

  const request = (path: string, init: { method?: string; body?: unknown } = {}) =>
    new NextRequest(`http://localhost:3000${path}`, {
      method: init.method, body: init.body === undefined ? undefined : JSON.stringify(init.body),
      headers: { cookie: stubCookie, "content-type": "application/json" },
    });
  async function play(): Promise<string[]> {
    sources = [];
    expect((await cameraGet(request(`/api/cameras?family_id=${STUB_FAMILY}&camera_id=door`))).status).toBe(200);
    expect((await cameraOffer(request("/api/cameras/webrtc?camera_id=door", { method: "POST", body: { type: "offer", sdp: "" } }))).status).toBe(200);
    return sources;
  }
  const old = `rtsp://admin:${PW}@10.0.0.5:554/live?channel=1#backchannel=0`;

  test("a camera saved before plays the same before and after the start-up move", async () => {
    rows.settings.push({ family_id: STUB_FAMILY, key: KEY, value: { cameras: [cam()] } });
    expect(await play()).toEqual([old, old]);
    const shown = await (await settingsGet(request(`/api/settings?family_id=${STUB_FAMILY}&key=${KEY}`))).text();
    expect(shown).not.toContain(PW);

    expect(await moveCameraLoginsOnce()).toBe(1);
    // The password is safe before the address loses it, and only over the row that was read.
    expect(writes.map((w) => w.table)).toEqual(["integration_secrets", "settings"]);
    expect(writes[1].url.searchParams.get("updated_at")).toBe("eq.2026-01-01T00:00:00+00:00");
    expect(JSON.stringify(rows.settings)).not.toContain(PW);
    expect(await play()).toEqual([old, old]);
    expect(await moveCameraLoginsOnce()).toBe(0);
  });

  test("a camera with one login for the stream and another for its snapshot keeps both", async () => {
    rows.settings.push({ family_id: STUB_FAMILY, key: KEY, value: { cameras: [cam({ snapshot_url: "rtsp://sub:other@10.0.0.5/sub" })] } });
    await moveCameraLoginsOnce();
    expect(await play()).toEqual(["rtsp://sub:other@10.0.0.5/sub", old]);
  });

  test("saving an address with a login stores and answers without it", async () => {
    const res = await settingsPut(request("/api/settings", { method: "PUT", body: { family_id: STUB_FAMILY, key: KEY, value: { cameras: [cam()] } } }));
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(PW);
    expect(JSON.stringify(rows.settings)).not.toContain(PW);
    expect(await play()).toEqual([old, old]);
  });
});
