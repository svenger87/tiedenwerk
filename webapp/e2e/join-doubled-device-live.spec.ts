import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { NextRequest } from "next/server";
import { hasServiceKey } from "./helpers/service-key";
import { lanPeer } from "./helpers/test-peer";
import { createAdminClient } from "../src/lib/db/server";
import { POST as join } from "../src/app/api/session/join/route";

/**
 * A device the family does not know yet is registered once, however many joins
 * arrive at the same moment (migration 165). One that a double tap registered
 * twice before that must still get in, as the first of the two. Against a real
 * database; the family is `claude-join-doubled-*` and deleted afterwards.
 */
test.skip(
  !hasServiceKey() || !(process.env.POSTGREST_URL || process.env.SUPABASE_URL),
  "needs KINBOARD_SERVICE_ROLE_KEY and POSTGREST_URL for a running stack",
);

const NAME = `claude-join-doubled-${Date.now()}`;
let family: { id: string; join_code: string } | undefined;

test.beforeAll(async () => {
  const code = randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase();
  const made = await createAdminClient().from("families").insert({ name: NAME, join_code: code }).select("id, join_code").single();
  if (made.error) throw new Error(made.error.message);
  family = made.data as { id: string; join_code: string };
});
test.afterAll(async () => {
  if (family) await createAdminClient().from("families").delete().eq("id", family.id);
});

const tap = (hardwareId: string, more: Record<string, unknown> = {}) =>
  join(
    new NextRequest("http://localhost:3000/api/session/join", {
      method: "POST",
      headers: { "content-type": "application/json", ...lanPeer("10.97") },
      body: JSON.stringify({ joinCode: family!.join_code, deviceName: hardwareId, hardwareId, ...more }),
    }),
  );

test("joins at the same moment register the device once, and all of them get in as it", async () => {
  const db = createAdminClient();
  for (let round = 0; round < 5; round++) {
    const hardwareId = `${NAME}-${round}`;
    const answers = await Promise.all(Array.from({ length: 6 }, () => tap(hardwareId, { wallScreen: true })));
    const devices = await Promise.all(answers.map(async (a) => ((await a.json()) as { device: { id: string; is_kiosk: boolean } }).device));
    expect(answers.map((a) => a.status)).toEqual(Array(6).fill(200));
    const { data } = await db.from("devices").select("id, name, is_kiosk").eq("hardware_id", hardwareId);
    expect(data, "one entry in the device list").toEqual([{ id: devices[0].id, name: hardwareId, is_kiosk: true }]);
    expect(new Set(devices.map((d) => d.id)).size).toBe(1);
  }
});

test("two devices at the same moment stay two", async () => {
  const [a, b] = await Promise.all([tap(`${NAME}-a`), tap(`${NAME}-b`)]);
  expect((await a.json()).device.id).not.toBe((await b.json()).device.id);
});

test("a device with two entries joins as the first of them", async () => {
  const db = createAdminClient();
  if (!family) throw new Error("no family");
  const row = { family_id: family.id, name: NAME, hardware_id: NAME };
  const second = await db.from("devices").insert({ ...row, created_at: "2026-12-02T10:00:01Z" }).select("id").single();
  const first = await db.from("devices").insert({ ...row, created_at: "2026-12-02T10:00:00Z" }).select("id").single();
  expect([first.error, second.error]).toEqual([null, null]);

  const answer = await tap(NAME);
  const body = await answer.json();
  expect(answer.status, JSON.stringify(body.error)).toBe(200);
  expect(body.device.id).toBe(first.data!.id);
});
