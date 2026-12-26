import { test, expect } from "@playwright/test";
import { NextRequest } from "next/server";
import { hasServiceKey } from "./helpers/service-key";
import { allowNewFamilies, lanPeer } from "./helpers/test-peer";
import { createAdminClient } from "../src/lib/db/server";
import { SESSION_COOKIE } from "../src/lib/session";
import { SETTINGS_UNLOCK_TTL_S } from "../src/lib/settings-pin";
import { POST as createFamily } from "../src/app/api/session/create/route";
import { POST as joinFamily } from "../src/app/api/session/join/route";
import { POST as pinRoute } from "../src/app/api/pin/route";

/**
 * Against a real database, in process with real session cookies:
 *
 * - POST /api/pin "renew" starts a running unlock's fifteen minutes again, and
 *   never brings back one that ran out or was ended by a PIN change;
 * - "This is the wall screen" on the join page sets devices.is_kiosk for a new
 *   device, and leaves a device the family knows as Settings has it.
 *
 * Skipped without a service key and POSTGREST_URL. Families and devices are
 * `claude-pin-renew-*`, deleted afterwards.
 */

const HAS_STACK = hasServiceKey() && !!(process.env.POSTGREST_URL || process.env.SUPABASE_URL);
test.skip(!HAS_STACK, "needs a service-role key and POSTGREST_URL for a running stack");
allowNewFamilies();
test.describe.configure({ mode: "serial" });

const P = `claude-pin-renew-${Date.now()}`;
interface Screen {
  familyId: string;
  joinCode: string;
  deviceId: string;
  isKiosk: boolean | null;
  cookie: string;
}
let db: any;
const made: string[] = [];

function req(path: string, body: unknown, cookie?: string): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      ...lanPeer("10.95"),
      ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}),
    },
  });
}

async function screen(res: Awaited<ReturnType<typeof createFamily>>): Promise<Screen> {
  const json = await res.json();
  if (json.family?.id && !made.includes(json.family.id)) made.push(json.family.id);
  expect(res.status, JSON.stringify(json.error ?? "")).toBe(200);
  return {
    familyId: json.family.id,
    joinCode: json.family.join_code,
    deviceId: json.device.id,
    isKiosk: json.device.is_kiosk,
    cookie: res.cookies.get(SESSION_COOKIE)!.value,
  };
}
const household = async (suffix: string, extra: object = {}) =>
  screen(
    await createFamily(
      req("/api/session/create", { familyName: `${P}-${suffix}`, deviceName: `${P}-${suffix}`, hardwareId: `${P}-${suffix}`, ...extra }),
    ),
  );
const join = async (joinCode: string, suffix: string, extra: object = {}) =>
  screen(await joinFamily(req("/api/session/join", { joinCode, deviceName: `${P}-${suffix}`, hardwareId: `${P}-${suffix}`, ...extra })));

const pin = (s: Screen, action: string, value?: string) =>
  pinRoute(req("/api/pin", { family_id: s.familyId, action, pin: value }, s.cookie));
async function until(s: Screen): Promise<number | null> {
  const { data } = await db.from("device_sessions").select("settings_unlocked_until").eq("device_id", s.deviceId).single();
  return data.settings_unlocked_until ? new Date(data.settings_unlocked_until).getTime() : null;
}
const setUntil = (s: Screen, at: Date) =>
  db.from("device_sessions").update({ settings_unlocked_until: at.toISOString() }).eq("device_id", s.deviceId);

test.beforeAll(() => {
  db = createAdminClient();
});
test.afterAll(async () => {
  if (!db) return;
  for (const id of made) await db.rpc("delete_family", { p_family_id: id });
  const { count } = await db.from("families").select("id", { count: "exact", head: true }).like("name", `${P}-%`);
  expect(count).toBe(0);
});

test("a running unlock is renewed to the full window from now, and no further", async () => {
  const h = await household("run");
  expect((await pin(h, "set", "4711")).status).toBe(200);
  await setUntil(h, new Date(Date.now() + 60_000));

  const before = Date.now();
  expect((await pin(h, "renew")).status).toBe(200);
  const at = (await until(h))!;
  expect(at).toBeGreaterThanOrEqual(before + SETTINGS_UNLOCK_TTL_S * 1000 - 1000);
  // Renewing twice does not add up.
  expect((await pin(h, "renew")).status).toBe(200);
  expect((await until(h))!).toBeLessThanOrEqual(Date.now() + SETTINGS_UNLOCK_TTL_S * 1000);
});

test("an unlock that has ended is not brought back", async () => {
  const h = await household("ended");
  // No PIN, no unlock: nothing to renew.
  expect((await pin(h, "renew")).status).toBe(403);
  expect(await until(h)).toBeNull();

  expect((await pin(h, "set", "4711")).status).toBe(200);
  const past = new Date(Date.now() - 1000);
  await setUntil(h, past);
  const late = await pin(h, "renew");
  expect(late.status).toBe(403);
  expect(await late.json()).toEqual({ error: "pin_required" });
  expect(await until(h)).toBe(past.getTime());

  // Another device changes the PIN: this one's unlock was earned with the old one.
  expect((await (await pin(h, "verify", "4711")).json()).valid).toBe(true);
  const other = await join(h.joinCode, "ended-2");
  expect((await (await pin(other, "verify", "4711")).json()).valid).toBe(true);
  expect((await pin(other, "set", "1234")).status).toBe(200);
  expect((await pin(h, "renew")).status).toBe(403);
  expect(await until(h)).toBeNull();
  expect((await pin(other, "renew")).status).toBe(200);
});

test("the wall screen chosen on the join page is one; a known device keeps what Settings says", async () => {
  const wall = await household("wall", { wallScreen: true });
  expect(wall.isKiosk).toBe(true);
  expect((await household("phone")).isKiosk).toBe(false);

  expect((await join(wall.joinCode, "tablet", { wallScreen: true })).isKiosk).toBe(true);
  expect((await join(wall.joinCode, "mobile", { wallScreen: "true" })).isKiosk).toBe(false);
  // The same device again, answering differently: not a way around the switch behind the PIN.
  expect((await join(wall.joinCode, "tablet")).isKiosk).toBe(true);
  expect((await join(wall.joinCode, "mobile", { wallScreen: true })).isKiosk).toBe(false);
});
