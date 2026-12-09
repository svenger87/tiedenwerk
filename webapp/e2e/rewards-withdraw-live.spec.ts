import { test, expect } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { request as pwRequest, type APIRequestContext } from "@playwright/test";
import { postJoin } from "./session";
import { psql, psqlRow, sqlText } from "./helpers/assistant-connect";

/**
 * Who may answer a reward request, and a child's withdrawal of one, against
 * the running server (owner's decisions of 2026-12-09, the Rewards page
 * redesign):
 *
 *   - Yes / No moved onto /rewards, a page any device of the family opens,
 *     a child's own wall panel included. The decide route must refuse a
 *     device that has not entered the settings PIN -- the server's check,
 *     not the page's PIN dialog.
 *   - A child may withdraw a waiting request with no PIN: only a pending
 *     one, only in its own family, and the held points come back once.
 *   - Withdraw and approve at the same moment end in exactly one of the two.
 *
 * Two devices of one throwaway family `claude-rw-*`: a parent's, which knows
 * the PIN, and a child's, which never entered it. Needs FAMILY_CODE (a
 * running stack and server, PLAYWRIGHT_BASE_URL); everything it creates is
 * removed again, leftovers of an aborted run first.
 */

const BASE = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
const P = "claude-rw-";
const PIN = "4712";
const ROUNDS = 8;

test.describe.configure({ mode: "serial" });
test.skip(!process.env.FAMILY_CODE, "needs FAMILY_CODE and a running stack");

let parent: APIRequestContext;
let child: APIRequestContext;
let famId = "";
let otherFamId = "";
let childId = "";
let otherChildId = "";

function purge(id: string) {
  if (!id) return;
  psql(`DELETE FROM scheduled_notifications WHERE family_id = ${sqlText(id)}`);
  psql(`DELETE FROM point_redemptions WHERE family_id = ${sqlText(id)}`);
  psql(`DELETE FROM todo_point_awards WHERE family_id = ${sqlText(id)}`);
  psql(`DELETE FROM creatures WHERE family_id = ${sqlText(id)}`);
  // The cascade stops at the soft-delete trigger on people: delete twice.
  for (let i = 0; i < 2; i++) psql(`DELETE FROM people WHERE family_id = ${sqlText(id)}`);
  psql(`DELETE FROM integration_secrets WHERE family_id = ${sqlText(id)}`);
  psql(`DELETE FROM families WHERE id = ${sqlText(id)}`);
}

/** A request waiting for a parent, written past the request's own checks. */
function pendingRequest(person = childId, family = famId, cost = 30): string {
  return psqlRow(
    `INSERT INTO point_redemptions (family_id, person_id, title, cost_points) VALUES (${sqlText(family)}, ${sqlText(person)}, '${P}ice', ${cost}) RETURNING id`,
  );
}

const status = (id: string) => psql(`SELECT coalesce((SELECT status FROM point_redemptions WHERE id = ${sqlText(id)}), 'gone')`);
const totals = () => JSON.parse(psql(`SELECT point_person_totals(${sqlText(famId)}, ${sqlText(childId)})`)) as { pending: number; spent: number; balance: number };
const lockAll = () => psql(`UPDATE device_sessions SET settings_unlocked_until = NULL WHERE family_id = ${sqlText(famId)}`);
const withdraw = (ctx: APIRequestContext, id: string) => ctx.post(`/api/rewards/redemptions/${id}/withdraw`);
const decide = (ctx: APIRequestContext, id: string, s: "approved" | "denied") => ctx.patch(`/api/rewards/redemptions/${id}`, { data: { status: s } });

async function unlockParent() {
  const verify = await parent.post("/api/pin", { data: { family_id: famId, action: "verify", pin: PIN } });
  expect((await verify.json()).valid).toBe(true);
}

test.beforeAll(async () => {
  test.setTimeout(90_000);
  for (const id of psql(`SELECT string_agg(id::text, ',') FROM families WHERE name LIKE '${P}%'`).split(",").filter(Boolean)) purge(id);
  psql(`DELETE FROM devices WHERE hardware_id LIKE '${P}%'`);

  const code = `RW${randomBytes(4).toString("hex").toUpperCase()}`;
  famId = psqlRow(`INSERT INTO families (name, join_code, setup_completed) VALUES ('${P}family', '${code}', true) RETURNING id`);
  otherFamId = psqlRow(`INSERT INTO families (name, join_code, setup_completed) VALUES ('${P}other', 'RX${randomBytes(4).toString("hex").toUpperCase()}', true) RETURNING id`);
  childId = psqlRow(`INSERT INTO people (family_id, name, is_child) VALUES ('${famId}', '${P}kid', true) RETURNING id`);
  otherChildId = psqlRow(`INSERT INTO people (family_id, name, is_child) VALUES ('${otherFamId}', '${P}otherkid', true) RETURNING id`);
  psql(`INSERT INTO creatures (person_id, family_id) VALUES ('${childId}', '${famId}')`);
  psql(`INSERT INTO todo_point_awards (family_id, person_id, completion_key, points) VALUES ('${famId}', '${childId}', '${P}award', 10000)`);

  parent = await pwRequest.newContext({ baseURL: BASE });
  child = await pwRequest.newContext({ baseURL: BASE });
  for (const [ctx, who] of [[parent, "parent"], [child, "child"]] as const) {
    const join = await postJoin(ctx, { joinCode: code, hardwareId: `${P}${who}-${Date.now()}`, deviceName: `${P}${who}` });
    expect(join.ok(), await join.text()).toBe(true);
  }
  // A family with no PIN is unlocked for everyone (as Settings is): set one,
  // so the refusals below are the PIN's, not its absence.
  const setPin = await parent.post("/api/pin", { data: { family_id: famId, action: "set", pin: PIN } });
  expect(setPin.ok(), await setPin.text()).toBe(true);
});

test.afterAll(async () => {
  purge(famId);
  purge(otherFamId);
  psql(`DELETE FROM devices WHERE hardware_id LIKE '${P}%'`);
  await parent?.dispose();
  await child?.dispose();
  expect(psql(`SELECT count(*) FROM families WHERE name LIKE '${P}%'`)).toBe("0");
});

test("a device that never entered the PIN cannot approve or deny, its own child's request included", async () => {
  lockAll();
  const id = pendingRequest();
  for (const s of ["approved", "denied"] as const) {
    const res = await decide(child, id, s);
    expect(res.status(), await res.text()).toBe(403);
    expect((await res.json()).error).toBe("pin_required");
  }
  // The parent's device, before it has entered the PIN this time: the same.
  const locked = await decide(parent, id, "approved");
  expect(locked.status()).toBe(403);
  expect(status(id)).toBe("pending");
  expect(totals().spent).toBe(0);

  // After the PIN, the parent's device may.
  await unlockParent();
  const ok = await decide(parent, id, "approved");
  expect(ok.status(), await ok.text()).toBe(200);
  expect(status(id)).toBe("approved");
  expect(totals().spent).toBe(30);
  // The parent's unlock is the parent's session's: the child's device is still refused.
  const id2 = pendingRequest();
  expect((await decide(child, id2, "approved")).status()).toBe(403);
  expect(status(id2)).toBe("pending");
  psql(`DELETE FROM point_redemptions WHERE id = ${sqlText(id2)}`);
});

test("a PIN typed for a decision opens the server for a minute, not Settings' fifteen", async () => {
  lockAll();
  const left = () =>
    Number(psql(`SELECT coalesce(extract(epoch FROM max(settings_unlocked_until) - now()), 0)::int FROM device_sessions
      WHERE family_id = ${sqlText(famId)} AND settings_unlocked_until IS NOT NULL`));
  const verify = await parent.post("/api/pin", { data: { family_id: famId, action: "verify", pin: PIN, scope: "decision" } });
  expect((await verify.json()).valid).toBe(true);
  // The decision goes through...
  const id = pendingRequest();
  expect((await decide(parent, id, "denied")).status()).toBe(200);
  // ...and the window it opened is about a minute, so a child at the same
  // screen cannot use it to change Settings through the API afterwards.
  expect(left()).toBeGreaterThan(30);
  expect(left()).toBeLessThanOrEqual(61);
  // A parent who unlocked Settings keeps the fifteen minutes: a decision never shortens it.
  await unlockParent();
  expect(left()).toBeGreaterThan(14 * 60);
  const again = await parent.post("/api/pin", { data: { family_id: famId, action: "verify", pin: PIN, scope: "decision" } });
  expect((await again.json()).valid).toBe(true);
  expect(left()).toBeGreaterThan(14 * 60);
  lockAll();
});

test("a child withdraws a waiting request with no PIN; the held points come back exactly once", async () => {
  lockAll();
  const before = totals();
  const id = pendingRequest();
  expect(totals().pending).toBe(before.pending + 30);
  psql(`INSERT INTO scheduled_notifications (family_id, notification_type, scheduled_for, title, related_entity_type, related_entity_id) VALUES (${sqlText(famId)}, 'reward_requested', now() + interval '1 hour', '${P}push', 'point_redemption', ${sqlText(id)})`);

  // A double tap: both at once, then once more.
  const [a, b] = await Promise.all([withdraw(child, id), withdraw(child, id)]);
  expect([a.status(), b.status()].sort()).toEqual([200, 404]);
  expect((await withdraw(child, id)).status()).toBe(404);
  expect(status(id)).toBe("gone");
  expect(totals()).toMatchObject({ pending: before.pending, spent: before.spent, balance: before.balance });
  // The parents' push about it, not yet sent, went with it.
  expect(psql(`SELECT count(*) FROM scheduled_notifications WHERE related_entity_id = ${sqlText(id)}`)).toBe("0");
});

test("only a waiting request: one already answered stays as it is", async () => {
  await unlockParent();
  const id = pendingRequest();
  expect((await decide(parent, id, "denied")).status()).toBe(200);
  const res = await withdraw(child, id);
  expect(res.status()).toBe(409);
  expect((await res.json()).error).toBe("already_decided");
  expect(status(id)).toBe("denied");
});

test("another family's request is not found, and stays", async () => {
  const theirs = pendingRequest(otherChildId, otherFamId);
  const res = await withdraw(child, theirs);
  expect(res.status()).toBe(404);
  expect(status(theirs)).toBe("pending");
  // Nor can a session of this family decide it.
  await unlockParent();
  expect((await decide(parent, theirs, "approved")).status()).toBe(404);
  expect(status(theirs)).toBe("pending");
});

test("withdraw and approve at the same moment: exactly one of the two happens", async () => {
  test.setTimeout(120_000);
  await unlockParent();
  let approvedCount = 0;
  let withdrawnCount = 0;
  const spentBefore = totals().spent;
  for (let round = 0; round < ROUNDS; round++) {
    const id = pendingRequest();
    // Alternate which is sent first, so neither always wins by arriving first.
    const [w, d] = round % 2 === 0
      ? await Promise.all([withdraw(child, id), decide(parent, id, "approved")])
      : await Promise.all([decide(parent, id, "approved"), withdraw(child, id)]).then(([x, y]) => [y, x] as const);
    const outcome = status(id);
    const wins = [w.status(), d.status()].filter((s) => s === 200).length;
    expect(wins, `round ${round}: withdraw ${w.status()}, approve ${d.status()}`).toBe(1);
    if (d.status() === 200) {
      approvedCount++;
      expect(outcome).toBe("approved");
      expect(w.status()).toBe(409);
    } else {
      withdrawnCount++;
      expect(outcome).toBe("gone");
      expect(d.status()).toBe(404);
    }
  }
  expect(approvedCount + withdrawnCount).toBe(ROUNDS);
  // Every approval spent its points once; every withdrawal spent nothing and holds nothing.
  expect(totals()).toMatchObject({ spent: spentBefore + 30 * approvedCount, pending: 0 });
  test.info().annotations.push({ type: "race", description: `${approvedCount} approved first, ${withdrawnCount} withdrawn first` });
});
