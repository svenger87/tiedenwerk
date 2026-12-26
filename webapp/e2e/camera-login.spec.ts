import { test, expect } from "@playwright/test";
import { NextRequest } from "next/server";
import { ambiguousAddress, forgetMovedLogins, loginInAddress, moveCameraLogin } from "../src/lib/camera-login";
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
    ["behind a source prefix", "ffmpeg:rtsp://admin:pw@cam/s#video=h264", "ffmpeg:rtsp://cam/s#video=h264", "admin", "pw"],
    ["behind two of them", "exec:ffmpeg:rtsp://admin:pw@cam/s", "exec:ffmpeg:rtsp://cam/s", "admin", "pw"],
    ["no user name", "rtsp://:pw@cam/s", "rtsp://cam/s", "", "pw"],
  ];
  for (const [what, typed, address, username, password] of cases) {
    test(what, () => expect(loginInAddress(typed)).toEqual({ address, login: { username, password } }));
  }
  test("an address whose login has no clear end is called ambiguous, a clear one is not", () => {
    for (const a of ["rtsp://name:12/34@host/s", "rtsp://name:/x@host", "ffmpeg:rtsp://name:12?x@host", "rtsp://u:p@ss/word@host/s"]) {
      expect(ambiguousAddress(a), a).toBe(true);
    }
    for (const a of ["rtsp://10.0.0.5:554/a@b", "rtsp://u:p@10.0.0.5/a@b", "rtsp://name:12%2F34@host/s", "rtsp://name:pa/ss@host/s", "http://cam:1984/api?src=rtsp://u:p@x/s", "rtsp://cam:554/s", "", undefined]) {
      expect(ambiguousAddress(a), String(a)).toBe(false);
    }
  });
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
  test("the other address on another host does not get it", () => {
    const moved = moveCameraLogin(cam({ snapshot_url: "http://10.0.0.99/snap.jpg" }));
    expect(moved.auth).toBeUndefined();
    expect(moved.stream_auth).toEqual({ username: "admin", password: PW });
    const back = moveCameraLogin(cam({ stream_url: "rtsp://10.0.0.99/live", snapshot_url: `http://admin:${PW}@10.0.0.5/s.jpg` }));
    expect([back.auth, back.snapshot_auth]).toEqual([undefined, { username: "admin", password: PW }]);
  });
  test("an address that names another machine loses its stored login, unless one came with it", () => {
    const masked = "__masked__";
    const before = { cameras: [cam({ stream_url: "rtsp://10.0.0.5/live", stream_auth: { username: "admin", password: PW } })] };
    const after = (stream_url: string, password = masked) =>
      first(forgetMovedLogins({ cameras: [cam({ stream_url, stream_auth: { username: "admin", password } })] }, before, masked)).stream_auth;
    for (const url of ["rtsp://10.0.0.6/live", "rtsp://10.0.0.5:8554/live", "rtsps://10.0.0.5/live", "ffmpeg:rtsp://10.0.0.6/live"]) {
      expect(after(url), url).toBeUndefined();
    }
    for (const url of ["rtsp://10.0.0.5/other?x=1", "rtsp://10.0.0.5:554/live"]) expect(after(url), url).toBeDefined();
    expect(after("rtsp://10.0.0.6/live", "typed")).toEqual({ username: "admin", password: "typed" });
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
  /** Runs between the move's list of settings and its first write. */
  let afterList: (() => Promise<unknown>) | undefined;

  test.beforeEach(() => {
    afterList = undefined;
    process.env.GO2RTC_URL = "http://go2rtc.camera-login.invalid";
    sources = [];
    writes = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const method = init?.method ?? "GET";
      const table = url.pathname.split("/").pop()!;
      if (method === "GET" && table === "settings" && !url.searchParams.has("family_id")) {
        const listed = Response.json(structuredClone(rows.settings));
        await afterList?.();
        return listed;
      }
      if (method !== "GET" && (table === "settings" || table === "integration_secrets")) {
        const body = JSON.parse(String(init?.body)) as Cam;
        writes.push({ table, body, url });
        const kept = rows[table].filter((r) => r.key !== KEY);
        rows[table] = [...kept, { family_id: STUB_FAMILY, key: KEY, value: body.value }];
        await new Promise((done) => setTimeout(done, 5)); // room for another save to come in between
        return Response.json({ family_id: STUB_FAMILY, key: KEY, value: body.value }, { status: 201 });
      }
      if (method === "GET" && table === "settings" && url.searchParams.get("select")?.includes("updated_at") && url.searchParams.get("key") === `eq.${KEY}`) {
        return Response.json(rows.settings.filter((r) => r.key === KEY).map((r) => ({ ...r, updated_at: "2026-01-01T00:00:00+00:00" })));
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

  const save = (over: Cam) =>
    settingsPut(request("/api/settings", { method: "PUT", body: { family_id: STUB_FAMILY, key: KEY, value: { cameras: [cam(over)] } } }));

  test("a save during the start-up move wins, with its own password", async () => {
    rows.settings.push({ family_id: STUB_FAMILY, key: KEY, value: { cameras: [cam()] } });
    afterList = () => save({ stream_url: "rtsp://admin:newer@10.0.0.5:554/live" });
    expect(await moveCameraLoginsOnce()).toBe(0);
    expect(await play()).toEqual(Array(2).fill("rtsp://admin:newer@10.0.0.5:554/live"));
  });

  test("a save that starts while the move writes waits for it", async () => {
    rows.settings.push({ family_id: STUB_FAMILY, key: KEY, value: { cameras: [cam()] } });
    const move = moveCameraLoginsOnce();
    while (writes.length === 0) await new Promise((done) => setTimeout(done, 1));
    expect((await save({ stream_url: "rtsp://admin:newer@10.0.0.5:554/live" })).status).toBe(200);
    await move;
    expect(writes.map((w) => w.table)).toEqual(["integration_secrets", "settings", "integration_secrets", "settings"]);
    expect(await play()).toEqual(Array(2).fill("rtsp://admin:newer@10.0.0.5:554/live"));
  });

  test("an address changed to another host does not take the stored login along", async () => {
    await save({ snapshot_url: "http://10.0.0.99/s.jpg" });
    const shown = (await (await settingsGet(request(`/api/settings?family_id=${STUB_FAMILY}&key=${KEY}`))).json()) as { value: { cameras: Cam[] } };
    const camera = shown.value.cameras[0];
    expect(camera.stream_auth.username).toBe("admin");
    expect((await save({ ...camera, stream_url: "rtsp://10.0.0.77:554/live" })).status).toBe(200);
    sources = [];
    await cameraOffer(request("/api/cameras/webrtc?camera_id=door", { method: "POST", body: { type: "offer", sdp: "" } }));
    expect(sources).toEqual(["rtsp://10.0.0.77:554/live"]);
    expect(JSON.stringify(rows.integration_secrets)).not.toContain(PW);
  });

  test("an address whose login has no clear end is refused, without repeating it", async () => {
    const res = await save({ stream_url: "rtsp://name:12/34@cam/live" });
    expect(res.status).toBe(400);
    expect(await res.text()).not.toMatch(/12\/34|name:/);
    expect(writes).toEqual([]);
  });

  test("a login behind a source prefix goes back in behind it", async () => {
    await save({ stream_url: "ffmpeg:rtsp://admin:pw@10.0.0.5/live" });
    expect(JSON.stringify(rows.settings)).not.toContain("pw@");
    sources = [];
    await cameraOffer(request("/api/cameras/webrtc?camera_id=door", { method: "POST", body: { type: "offer", sdp: "" } }));
    expect(sources).toEqual(["ffmpeg:rtsp://admin:pw@10.0.0.5/live"]);
  });
});
