import { test, expect } from "@playwright/test";
import { hasServiceKey } from "./helpers/service-key";
import { createAdminClient } from "../src/lib/db/server";
import { ENDED_SESSION_DAYS, RESOLVED_HINT_DAYS, purgeTechnicalHistory } from "../src/lib/technical-history";
import { RULES } from "../src/lib/attention/rules";

/**
 * The nightly sweep of what the app wrote for itself (lib/technical-history.ts)
 * against PostgreSQL through PostgREST: old resolved hints and ended sign-ins
 * go; open and recent ones, a `once` rule's answers, and everything a family
 * wrote stay. Works in a family of its own, `claude-history`, removed again.
 */

const URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
test.skip(!(hasServiceKey() && URL) && !process.env.FAMILY_CODE, "needs a service role key and SUPABASE_URL for a running stack");

const FAMILY = "c1a0de00-0917-4000-8000-00000000f001";
const DEVICE = "c1a0de00-0917-4000-8000-00000000f0d1";
const NOW = new Date();
const days = (n: number) => new Date(NOW.getTime() + n * 24 * 3600_000).toISOString();
const ONCE = RULES.find((r) => r.once)!.id;

let db: any;
async function must(query: PromiseLike<{ data?: any; error: any }>) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

test.beforeAll(async () => {
  db = createAdminClient();
  await db.from("families").delete().eq("id", FAMILY);
  await must(db.from("families").insert({ id: FAMILY, name: "claude-history", join_code: "CLHIST917" }));
  await must(db.from("devices").insert({ id: DEVICE, family_id: FAMILY, name: "claude-history", hardware_id: "claude-history" }));
});

test.afterAll(async () => {
  await db.from("families").delete().eq("id", FAMILY);
});

test("old resolved hints and ended sign-ins go, everything else stays", async () => {
  const hint = (item_key: string, over: object) => ({
    family_id: FAMILY, rule_id: "overdue-tasks", item_key, title: item_key, state: "active", first_seen_at: days(-400), resolved_at: null, ...over,
  });
  await must(db.from("attention_items").insert([
    hint("old", { resolved_at: days(-RESOLVED_HINT_DAYS - 1) }),
    hint("old-answered", { resolved_at: days(-RESOLVED_HINT_DAYS - 1), state: "dismissed" }),
    hint("recent", { resolved_at: days(-RESOLVED_HINT_DAYS + 1) }),
    hint("open", {}),
    hint("once-answered", { rule_id: ONCE, resolved_at: days(-400), state: "acknowledged" }),
  ]));
  const session = (token_hash: string, expires: number, revoked: number | null) => ({
    family_id: FAMILY, device_id: DEVICE, token_hash: `claude-history-${token_hash}`, expires_at: days(expires),
    revoked_at: revoked === null ? null : days(revoked),
  });
  await must(db.from("device_sessions").insert([
    session("expired-long-ago", -ENDED_SESSION_DAYS - 1, null),
    session("revoked-long-ago", 200, -ENDED_SESSION_DAYS - 1),
    session("expired-lately", -1, null),
    session("revoked-lately", 200, -1),
    session("live", 200, null),
  ]));
  await must(db.from("messages").insert({ family_id: FAMILY, body: "claude-history", created_at: days(-400), acknowledged_at: days(-399) }));
  await must(db.from("timers").insert({ family_id: FAMILY, label: "claude-history", duration_seconds: 60, started_at: days(-400), dismissed_at: days(-400) }));

  const result = await purgeTechnicalHistory(db, NOW);
  expect(result.errors).toEqual([]);
  expect(result.hints).toBeGreaterThanOrEqual(2);
  expect(result.sessions).toBeGreaterThanOrEqual(2);

  const hints = await must(db.from("attention_items").select("item_key").eq("family_id", FAMILY));
  expect(hints.map((h: { item_key: string }) => h.item_key).sort()).toEqual(["once-answered", "open", "recent"]);
  const sessions = await must(db.from("device_sessions").select("token_hash").eq("family_id", FAMILY));
  expect(sessions.map((s: { token_hash: string }) => s.token_hash.replace("claude-history-", "")).sort())
    .toEqual(["expired-lately", "live", "revoked-lately"]);
  expect(await must(db.from("messages").select("body").eq("family_id", FAMILY))).toHaveLength(1);
  expect(await must(db.from("timers").select("label").eq("family_id", FAMILY))).toHaveLength(1);
});
