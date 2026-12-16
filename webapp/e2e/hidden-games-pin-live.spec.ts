import { test, expect } from "@playwright/test";
import { hasServiceKey } from "./helpers/service-key";
import { allowNewFamilies, lanPeer } from "./helpers/test-peer";
import { NextRequest } from "next/server";
import { createAdminClient } from "../src/lib/db/server";
import { SESSION_COOKIE } from "../src/lib/session";
import { POST as createFamily } from "../src/app/api/session/create/route";
import { POST as pinRoute } from "../src/app/api/pin/route";
import { PUT as settingsPut, DELETE as settingsDelete } from "../src/app/api/settings/route";

/**
 * Which games are on the shelf (#282) is a parent's choice, so the settings
 * route takes the settings PIN for it: a child's tablet that cannot open
 * Settings must not put the games back with a direct PUT, nor by deleting the
 * row (absent means every game). In process, against a real database, in a
 * throwaway family of its own that is deleted afterwards.
 *
 * Needs a stack: KINBOARD_SERVICE_ROLE_KEY and POSTGREST_URL (or
 * SUPABASE_URL), e.g. kbfresh's PostgREST with `webapp/.env.local` exported.
 */

const HAS_STACK = hasServiceKey() && !!(process.env.POSTGREST_URL || process.env.SUPABASE_URL);
test.skip(!HAS_STACK, "needs KINBOARD_SERVICE_ROLE_KEY and POSTGREST_URL for a running stack");
allowNewFamilies();
test.describe.configure({ mode: "serial" });

const NAME = `claude-hiddengames-${Date.now()}`;
const PIN = "5813";
let familyId = "";
let cookie = "";
let db: any;

function req(path: string, init: { method?: string; body?: unknown } = {}): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, {
    method: init.method ?? "GET",
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    headers: {
      "content-type": "application/json",
      ...lanPeer("10.97"),
      ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}),
    },
  });
}

async function storedRow(): Promise<unknown> {
  const { data, error } = await db.from("settings").select("value").eq("family_id", familyId).eq("key", "hidden_games").maybeSingle();
  expect(error).toBeNull();
  return data ? data.value : "absent";
}

const lock = () => db.from("device_sessions").update({ settings_unlocked_until: null }).eq("family_id", familyId);

test.beforeAll(async () => {
  db = createAdminClient();
  const res = await createFamily(req("/api/session/create", { method: "POST", body: { familyName: NAME, deviceName: NAME, hardwareId: NAME } }));
  const json = await res.json();
  expect(res.status, JSON.stringify(json)).toBe(200);
  familyId = json.family.id;
  cookie = res.cookies.get(SESSION_COOKIE)!.value;
  // Before any PIN: the parent's first choice, only the puzzle.
  const first = await settingsPut(req("/api/settings", { method: "PUT", body: { family_id: familyId, key: "hidden_games", value: ["sudoku", "words"] } }));
  expect(first.status).toBe(200);
  const set = await pinRoute(req("/api/pin", { method: "POST", body: { family_id: familyId, action: "set", pin: PIN } }));
  expect(set.status).toBe(200);
});

test.afterAll(async () => {
  if (!db) return;
  try {
    if (familyId) await db.from("families").delete().eq("id", familyId);
    await db.from("families").delete().like("name", "claude-hiddengames-%");
  } finally {
    await db.from("devices").delete().like("hardware_id", "claude-hiddengames-%");
  }
});

test("without the unlock, PUT and DELETE on hidden_games are 403 pin_required and the row stays", async () => {
  await lock();
  expect(await storedRow()).toEqual(["sudoku", "words"]);

  const put = await settingsPut(req("/api/settings", { method: "PUT", body: { family_id: familyId, key: "hidden_games", value: [] } }));
  expect(put.status).toBe(403);
  expect((await put.json()).error).toBe("pin_required");
  expect(await storedRow()).toEqual(["sudoku", "words"]);

  const del = await settingsDelete(req("/api/settings", { method: "DELETE", body: { family_id: familyId, key: "hidden_games" } }));
  expect(del.status).toBe(403);
  expect((await del.json()).error).toBe("pin_required");
  expect(await storedRow()).toEqual(["sudoku", "words"]);
});

test("after the PIN, the parent's change goes through", async () => {
  const verify = await pinRoute(req("/api/pin", { method: "POST", body: { family_id: familyId, action: "verify", pin: PIN } }));
  expect((await verify.json()).valid).toBe(true);
  const put = await settingsPut(req("/api/settings", { method: "PUT", body: { family_id: familyId, key: "hidden_games", value: ["sudoku"] } }));
  expect(put.status).toBe(200);
  expect(await storedRow()).toEqual(["sudoku"]);
});
