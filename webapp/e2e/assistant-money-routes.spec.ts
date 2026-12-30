import { expect, test } from "@playwright/test";
import { NextResponse, type NextRequest } from "next/server";
import { GET as readRequest, POST as answerRequest } from "../src/app/api/assistant-actions/[id]/route";
import { POST as setTrust } from "../src/app/api/assistants/[id]/trust/route";
import { POST as acknowledge } from "../src/app/api/integration/v1/messages/[id]/acknowledge/route";
import * as bookings from "../src/app/api/integration/v1/pocket-money/bookings/route";
import * as rewardRequests from "../src/app/api/integration/v1/rewards/requests/route";
import * as decisions from "../src/app/api/integration/v1/rewards/requests/[id]/decision/route";
import * as rewards from "../src/app/api/integration/v1/rewards/route";
import { PATCH as decide } from "../src/app/api/rewards/redemptions/[id]/route";
import { liveAssistantTrusted } from "../src/lib/home/action-requests-live";
import { INTEGRATION_SCOPES, type IntegrationScope } from "../src/lib/integration-auth";
import { DESTRUCTIVE_LIMIT } from "../src/lib/integration-limits";
import { forgetLimits } from "./helpers/forget-limits";
import { DEVICE, FAMILY, OTHER_FAMILY, PIN, routeRequest, withTableDb } from "./helpers/table-db";

/**
 * What an assistant's token may do with a child's points and pocket money, by
 * the real routes: which scope opens which door, that a decision waits for a
 * person with the settings PIN, that only a connection the family trusts goes
 * ahead alone, and that one Idempotency-Key never does a thing twice. The rules'
 * own cases are in reward-decisions, integration-rewards and assistant-trust.
 */

const db = withTableDb();
const MIA = "c1a0de00-0c02-4000-8000-0000000000a1";
const REWARD = "c1a0de00-0c02-4000-8000-0000000000c1";
const WAITING = "c1a0de00-0c02-4000-8000-0000000000e1";
const NOTICE = "c1a0de00-0c02-4000-8000-000000000011";
const ACTION = "c1a0de00-0c02-4000-8000-000000000022";
const TOKEN = "c1a0de00-0c02-4000-8000-000000000033";

const params = (id: string) => ({ params: Promise.resolve({ id }) });
let keys = 0;
/** A request to the Integration API, with an Idempotency-Key of its own unless given (null: none). */
function api(token: string, path: string, body?: unknown, key: string | null = `spec-key-${++keys}`): NextRequest {
  const request = routeRequest(body === undefined ? "GET" : "POST", path, body, { token });
  if (key) request.headers.set("idempotency-key", key);
  return request;
}
const said = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, unknown> });

const DECISION = `/api/integration/v1/rewards/requests/${WAITING}/decision`;
const askDecision = async (token: string, key?: string | null, body: unknown = { decision: "approve" }) => decisions.POST(api(token, DECISION, body, key), params(WAITING));
const askReward = (token: string, key?: string | null, body: unknown = { child: "Mia", reward: "Kino" }) => rewardRequests.POST(api(token, "/api/integration/v1/rewards/requests", body, key));
const askBooking = (token: string, key?: string | null, body: unknown = { person_id: MIA, amount: 5, type: "deposit" }) =>
  bookings.POST(api(token, "/api/integration/v1/pocket-money/bookings", body, key));

const requests = () => db.rows("assistant_action_requests");
const decided = () => db.calls.filter((c) => c.name === "decide_point_redemption");
const pushes = () => db.rows("scheduled_notifications").map((n) => n.notification_type);
/** An assistant's own token, trusted by the family. */
function trustedToken(): string {
  const token = db.token(["pocket_money:write"], { assistant: true });
  Object.assign(db.rows("integration_tokens").at(-1)!, { trusted_at: "2026-12-01T00:00:00Z" });
  return token;
}

/** How many minutes ahead the clock is. */
let minutes = 0;
const realNow = Date.now;
test.afterEach(() => { Date.now = realNow; });

test.beforeEach(() => {
  minutes = 0;
  Date.now = () => realNow() + minutes * 60_000;
  forgetLimits();
  db.setPin();
  Object.assign(db.tables, {
    people: [{ id: MIA, family_id: FAMILY, name: "Mia", is_child: true, deleted_at: null, created_at: "2026-01-01" }],
    creatures: [], messages: [], assistant_action_requests: [], scheduled_notifications: [],
    point_rewards: [{ id: REWARD, family_id: FAMILY, title: "Kino", icon: null, cost_points: 30, active: true }],
    point_redemptions: [{ id: WAITING, family_id: FAMILY, person_id: MIA, reward_id: REWARD, title: "Kino", icon: null, cost_points: 30, status: "pending", created_at: "2026-12-01T00:00:00Z" }],
    pocket_money_accounts: [{ id: "account", family_id: FAMILY, person_id: MIA, balance_cents: 1000, currency: "EUR" }],
  });
  db.rpc.point_person_totals = () => ({ balance: 100, earned: 100, spent: 0, pending: 30, owed: 0 });
  db.rpc.decide_point_redemption = ({ p_family_id, p_redemption_id, p_decision }) => {
    const row = db.rows("point_redemptions").find((r) => r.id === p_redemption_id && r.family_id === p_family_id);
    if (row?.status !== "pending") return { ok: false, error: row ? "already_decided" : "not_found" };
    row.status = p_decision;
    return { ok: true, status: p_decision, balance: 70 };
  };
  db.rpc.request_person_point_redemption = (args) => {
    const redemption = { id: `asked-${db.calls.length}`, family_id: args.p_family_id, person_id: args.p_person_id, reward_id: args.p_reward_id, title: "Kino", icon: null, cost_points: 30, status: "pending", created_at: "2026-12-02T00:00:00Z" };
    db.rows("point_redemptions").push(redemption);
    return { ok: true, redemption };
  };
});

test("each route opens to its one scope, and to no session cookie", async () => {
  // One thing each: a list to read, and three things to ask for.
  const methods = (route: object) => Object.keys(route).filter((name) => /^[A-Z]+$/.test(name));
  expect([rewards, rewardRequests, decisions, bookings].map(methods)).toEqual([["GET"], ["POST"], ["POST"], ["POST"]]);
  const ack = (token: string) => acknowledge(api(token, `/api/integration/v1/messages/${NOTICE}/acknowledge`, {}), params(NOTICE));
  const doors: Array<[IntegrationScope, (token: string) => Promise<Response>]> = [
    ["family:read", (token) => rewards.GET(api(token, "/api/integration/v1/rewards"))],
    ["pocket_money:write", askReward], ["pocket_money:write", askDecision], ["pocket_money:write", askBooking],
    ["announcements:write", ack],
  ];
  for (const [scope, call] of doors) {
    const others = db.token(INTEGRATION_SCOPES.filter((s) => s !== scope));
    expect((await call(others)).status, `${scope}: every other scope`).toBe(401);
  }
  const cookie = routeRequest("POST", DECISION, { decision: "approve" });
  cookie.headers.set("idempotency-key", "spec-with-cookie");
  expect((await decisions.POST(cookie, params(WAITING))).status).toBe(401);
  expect([db.writes, db.calls]).toEqual([[], []]);
  for (const [scope, call] of doors) expect((await call(db.token([scope]))).status, scope).not.toBe(401);
});

test("a decision an assistant asks for waits for a person: stored once, decided by nobody, whatever is sent again", async () => {
  const token = db.token(["pocket_money:write"], { assistant: true });
  expect((await askDecision(token, null)).status, "without an Idempotency-Key").toBe(400);
  expect(requests()).toEqual([]);

  const first = await said(await askDecision(token, "spec-decide-1"));
  expect(first).toMatchObject({ status: 202, body: { status: "pending_confirmation", decision: "approve" } });
  const again = await askDecision(token, "spec-decide-1");
  expect(again.headers.get("idempotent-replay")).toBe("true");
  expect(await said(again)).toEqual(first);
  expect((await askDecision(token, "spec-decide-1", { decision: "decline" })).status, "the same key for something else").toBe(409);

  expect(requests()).toMatchObject([{ family_id: FAMILY, kind: "reward_decision", status: "pending", data: { redemption_id: WAITING, decision: "approve" } }]);
  expect([decided(), pushes(), db.rows("messages")]).toEqual([[], [], []]);
  expect(db.rows("point_redemptions")[0].status).toBe("pending");
});

test("a refused ask gives its key back, so it can be sent again once it is possible", async () => {
  const token = db.token(["pocket_money:write"], { assistant: true });
  db.rpc.point_person_totals = () => ({ balance: 5 });
  expect(await said(await askDecision(token, "spec-too-poor"))).toMatchObject({ status: 409, body: { reason: "insufficient_points" } });
  expect(db.rows("integration_idempotency")).toEqual([]);
  db.rpc.point_person_totals = () => ({ balance: 100 });
  expect((await askDecision(token, "spec-too-poor")).status).toBe(202);
});

test("a trusted assistant's decision runs at once and only once, tells the child, and leaves a notice", async () => {
  const token = trustedToken();
  const first = await said(await askDecision(token, "spec-trusted-1"));
  expect(first).toMatchObject({ status: 200, body: { status: "done", allowed_by_trust: true } });
  expect(await said(await askDecision(token, "spec-trusted-1"))).toEqual(first);
  expect(decided().map((c) => c.args)).toEqual([{ p_family_id: FAMILY, p_redemption_id: WAITING, p_decision: "approved", p_device_id: null }]);
  expect(pushes()).toEqual(["reward_decided"]);
  expect(db.rows("messages")).toMatchObject([{ family_id: FAMILY, action_request_id: requests()[0].id }]);
});

test("a booking waits for a person too, and runs at once and only once for a trusted assistant", async () => {
  const booked = () => db.calls.filter((c) => c.name !== "point_person_totals");
  db.rpc.book_pocket_money = () => ({ ok: true, transaction: { id: "tx" }, balance_cents: 1500 });
  const token = db.token(["pocket_money:write"], { assistant: true });
  expect((await askBooking(token, null)).status).toBe(400);
  const first = await said(await askBooking(token, "spec-booking-1"));
  expect(first).toMatchObject({ status: 202, body: { status: "pending_confirmation" } });
  expect(await said(await askBooking(token, "spec-booking-1"))).toEqual(first);
  expect(requests()).toMatchObject([{ kind: "pocket_money", status: "pending" }]);
  expect(booked()).toEqual([]);

  const trusted = trustedToken();
  const done = await said(await askBooking(trusted, "spec-booking-2"));
  expect(done).toMatchObject({ status: 200, body: { status: "done", allowed_by_trust: true } });
  expect(await said(await askBooking(trusted, "spec-booking-2"))).toEqual(done);
  expect(booked()).toHaveLength(1);
});

test("trust is an assistant's own connection of this family, switched on and not revoked, asked for every time", async () => {
  const row = { id: TOKEN, family_id: FAMILY, trusted_at: "2026-12-01T00:00:00Z", revoked_at: null, oauth_client_id: "https://assistant.invalid/meta" };
  const trusted = (change: object = {}) => {
    db.tables.integration_tokens = [{ ...row, id: "another-token" }, { ...row, ...change }];
    return liveAssistantTrusted(FAMILY, TOKEN);
  };
  expect(await trusted()).toBe(true);
  expect(await trusted({ family_id: OTHER_FAMILY })).toBe(false);
  expect(await trusted({ trusted_at: null })).toBe(false);
  expect(await trusted({ revoked_at: "2026-12-02T00:00:00Z" })).toBe(false);
  expect(await trusted({ oauth_client_id: null }), "a token made by hand").toBe(false);
  expect(await trusted()).toBe(true);
});

test("only a person at a screen trusts an assistant, with the PIN, and only a live one of this family", async () => {
  const connection = { id: TOKEN, family_id: FAMILY, trusted_at: null, revoked_at: null, oauth_client_id: "https://assistant.invalid/meta" };
  const other = "c1a0de00-0c02-4000-8000-000000000034";
  const handMade = "c1a0de00-0c02-4000-8000-000000000035";
  const token = db.token([...INTEGRATION_SCOPES], { assistant: true });
  db.rows("integration_tokens").push(connection, { ...connection, id: other, family_id: OTHER_FAMILY }, { ...connection, id: handMade, oauth_client_id: null });
  const trust = async (id: string, body: object, options = {}) =>
    (await setTrust(routeRequest("POST", `/api/assistants/${id}/trust`, body, options), params(id))).status;

  expect(await trust(TOKEN, { trusted: true, pin: PIN }, { token })).toBe(401);
  expect(await trust(TOKEN, { trusted: true })).toBe(400);
  expect(await trust(TOKEN, { trusted: true, pin: "0000" })).toBe(403);
  expect(await trust(other, { trusted: true, pin: PIN })).toBe(404);
  expect(await trust(handMade, { trusted: true, pin: PIN })).toBe(404);
  expect(db.rows("integration_tokens").filter((t) => t.trusted_at)).toEqual([]);
  expect(await trust(TOKEN, { trusted: true, pin: PIN })).toBe(200);
  expect(db.rows("integration_tokens").filter((t) => t.trusted_at)).toMatchObject([{ id: TOKEN, trusted_by_device_id: DEVICE }]);
  expect(await trust(TOKEN, { trusted: false })).toBe(200);
  expect(db.rows("integration_tokens").filter((t) => t.trusted_at)).toEqual([]);
});

test("what an assistant asked is confirmed by a screen's session with the PIN, never by a token", async () => {
  const token = db.token([...INTEGRATION_SCOPES], { assistant: true });
  await askDecision(token);
  requests()[0].id = ACTION; // the stand-in's ids are not the database's UUIDs
  const path = `/api/assistant-actions/${ACTION}`;
  const answer = async (body: object, options = {}) => (await answerRequest(routeRequest("POST", path, body, options), params(ACTION))).status;
  expect((await readRequest(routeRequest("GET", path, undefined, { token }), params(ACTION))).status).toBe(401);
  expect(await answer({ decision: "approve", pin: PIN }, { token })).toBe(401);
  expect(await answer({ decision: "approve", pin: "0000" })).toBe(403);
  expect(await answer({ decision: "approve" })).toBeGreaterThanOrEqual(400);
  expect(decided()).toEqual([]);
  expect(await answer({ decision: "approve", pin: PIN })).toBe(200);
  expect(decided().map((c) => c.args)).toEqual([{ p_family_id: FAMILY, p_redemption_id: WAITING, p_decision: "approved", p_device_id: DEVICE }]);
  expect(pushes()).toEqual(["reward_decided"]);
});

test("the inbox decides with the PIN sent along or an unlocked device, never for a token, and tells the child", async () => {
  const token = db.token([...INTEGRATION_SCOPES]);
  const answer = async (body: object, options = {}): Promise<NextResponse | Response> =>
    decide(routeRequest("PATCH", `/api/rewards/redemptions/${WAITING}`, body, options), params(WAITING));
  expect((await answer({ status: "approved", pin: PIN }, { token })).status).toBe(401);
  expect(await said(await answer({ status: "approved" }))).toEqual({ status: 403, body: { error: "pin_required" } });
  expect((await answer({ status: "approved", pin: "0000" })).status).toBe(403);
  expect([decided(), pushes()]).toEqual([[], []]);
  expect((await answer({ status: "denied", pin: PIN })).status).toBe(200);
  expect(db.rows("point_redemptions")[0].status).toBe("denied");
  expect(pushes()).toEqual(["reward_decided"]);
  db.rows("point_redemptions")[0].status = "pending";
  db.unlock();
  expect((await answer({ status: "approved" })).status).toBe(200);
});

test("asking for a reward tells the parents once; a repeat costs nothing, and an assistant's asks run out", async () => {
  const token = db.token(["pocket_money:write"], { assistant: true });
  const asked = () => db.calls.filter((c) => c.name === "request_person_point_redemption");
  expect((await askReward(token, null)).status).toBe(400);
  const first = await said(await askReward(token, "spec-ask-first"));
  expect(first.status).toBe(201);
  expect(asked().map((c) => c.args)).toEqual([{ p_family_id: FAMILY, p_person_id: MIA, p_reward_id: REWARD, p_device_id: null }]);
  expect(pushes()).toEqual(["reward_requested"]);

  // A repeat is answered from the first, and spends nothing of the budget.
  for (let i = 0; i < 3; i++) expect(await said(await askReward(token, "spec-ask-first"))).toEqual(first);
  expect((await askReward(token, "spec-ask-first", { child: "Mia", reward: REWARD })).status).toBe(409);
  for (let i = 1; i < DESTRUCTIVE_LIMIT; i++) {
    // No more than ten a minute: that every request counts towards a limit of its own is another matter.
    if (i % 10 === 0) minutes++;
    expect((await askReward(token)).status, `ask ${i + 1}`).toBe(201);
  }
  minutes++;
  const over = await askReward(token, "spec-ask-over");
  expect(over.status).toBe(429);
  expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(asked()).toHaveLength(DESTRUCTIVE_LIMIT);
  expect(await said(await askReward(token, "spec-ask-first")), "a repeat still answers").toEqual(first);

  // What was refused can be sent again later with its key.
  forgetLimits();
  expect((await askReward(token, "spec-ask-over")).status).toBe(201);
  const refused = await askReward(token, "spec-ask-nobody", { child: "Niemand", reward: "Kino" });
  expect(refused.status).toBe(400);
  expect(db.rows("integration_idempotency").map((r) => r.idempotency_key)).not.toContain("spec-ask-nobody");
});

test("an assistant cannot clear the notice of what it did, but may acknowledge another message", async () => {
  const other = "c1a0de00-0c02-4000-8000-000000000012";
  const message = { family_id: FAMILY, body: "x", acknowledged_at: null, created_at: "2026-12-01T00:00:00Z", expires_at: null };
  db.tables.messages = [{ ...message, id: NOTICE, action_request_id: ACTION }, { ...message, id: other, action_request_id: null }];
  const token = db.token(["announcements:write"], { assistant: true });
  const ack = async (id: string) => (await acknowledge(api(token, `/api/integration/v1/messages/${id}/acknowledge`, {}), params(id))).status;
  expect(await ack(NOTICE)).toBe(403);
  expect(db.writes).toEqual([]);
  expect(await ack(other)).toBe(200);
  expect(db.writes.map((w) => [w.table, w.touched.map((row) => row.id)])).toEqual([["messages", [other]]]);
});
