/**
 * The rewards page's words for a child's requests and reward cards, worked
 * out here so the rules are tested without a browser
 * (e2e/rewards-redesign.spec.ts): when a request was made or answered, what a
 * reward card offers, and which message an error from the server gets.
 */

import { addDays } from "@/lib/local-date";
import { pointsMissing, type PointTotals } from "./points";

/** A day relative to today, in the family's time zone: today, yesterday, or a date. */
export type RequestDay = { kind: "today" } | { kind: "yesterday" } | { kind: "date"; date: Date };

/** `YYYY-MM-DD` of an instant in a time zone (the screen's own when none is given). */
function dayKey(at: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", timeZone ? { timeZone } : {}).format(at);
}

/**
 * "today", "yesterday", or the date itself, for "Wartet seit gestern" and
 * "Genehmigt am 28. Nov.". By the family's calendar, so a request made at
 * 23:30 is "yesterday" at 00:10, not "today" for another 22 hours.
 */
export function requestDay(at: string | Date, now: Date, timeZone?: string): RequestDay {
  const date = typeof at === "string" ? new Date(at) : at;
  const day = dayKey(date, timeZone);
  const today = dayKey(now, timeZone);
  if (day === today) return { kind: "today" };
  if (day === addDays(today, -1)) return { kind: "yesterday" };
  return { kind: "date", date };
}

/** What a reward card offers this child now. */
export type RewardCardState =
  | { kind: "requested" }
  | { kind: "affordable" }
  | { kind: "missing"; count: number };

/**
 * A reward already waiting for a parent says "Angefragt" instead of offering
 * Einlösen again (the database would take a second one, and the child would
 * have asked twice by accident). Otherwise: enough points, or how many more
 * -- owed points included (pointsMissing).
 */
export function rewardCardState(
  reward: { id: string; cost_points: number },
  totals: Pick<PointTotals, "available" | "owed">,
  pendingRewardIds: ReadonlySet<string>,
): RewardCardState {
  if (pendingRewardIds.has(reward.id)) return { kind: "requested" };
  const missing = pointsMissing(totals, reward.cost_points);
  return missing === 0 ? { kind: "affordable" } : { kind: "missing", count: missing };
}

/**
 * The message for a refused request. A reward switched off meanwhile, or a
 * creature switched off, cannot be helped by "please try again": say what
 * happened instead.
 */
export function redeemErrorKey(code: string): "rewardNotEnoughPoints" | "rewardGone" | "rewardNoCreature" | "rewardRequestFailed" {
  switch (code) {
    case "insufficient_points": return "rewardNotEnoughPoints";
    case "no_reward": return "rewardGone";
    case "no_creature": return "rewardNoCreature";
    default: return "rewardRequestFailed";
  }
}

/** The message for a refused withdrawal: a parent answered first, or it failed. */
export function withdrawErrorKey(code: string): "requestAnsweredMeanwhile" | "requestWithdrawFailed" {
  return code === "already_decided" || code === "not found" ? "requestAnsweredMeanwhile" : "requestWithdrawFailed";
}

/**
 * The message for a refused decision. Null when the PIN was asked for and
 * the person cancelled: nothing happened and nothing needs saying.
 */
export function decideErrorKey(code: string): "requestAnsweredMeanwhile" | "decideNotEnoughPoints" | "decidePinRefused" | "decideFailed" {
  switch (code) {
    case "already_decided":
    case "not found": return "requestAnsweredMeanwhile";
    case "insufficient_points": return "decideNotEnoughPoints";
    // Refused for the PIN after all (none sent, a wrong one, too many tries): say so.
    case "pin_required":
    case "pin_wrong":
    case "rate_limited": return "decidePinRefused";
    default: return "decideFailed";
  }
}
