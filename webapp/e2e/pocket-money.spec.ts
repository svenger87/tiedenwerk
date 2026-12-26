import { test, expect } from "@playwright/test";
import { allowanceDue, allowanceSchedule, nextAllowanceDay, daysUntil } from "../src/lib/pocket-money/allowance";
import {
  tierFromBalance,
  nextTierThreshold,
  effectiveBestTier,
} from "../src/lib/pocket-money/interest";

/**
 * Pure-logic regression tests for the pocket-money model.
 *
 * No browser, no stack — Playwright is just the runner. Two behaviours
 * are pinned here because both were user-reported problems:
 *
 *   - the avatar stage must fall when money is spent (it used to track
 *     lifetime earnings and never moved), while the best-ever badge
 *     must not fall with it;
 *   - the next-allowance prediction must agree with the cron, which is
 *     what makes a quiet fortnight legible instead of looking broken.
 */

test.describe("avatar stage tracks the current balance", () => {
  test("stage rises with the balance", () => {
    expect(tierFromBalance(0)).toBe(1);
    expect(tierFromBalance(49)).toBe(1);
    expect(tierFromBalance(50)).toBe(2);
    expect(tierFromBalance(150)).toBe(3);
    expect(tierFromBalance(400)).toBe(4);
    expect(tierFromBalance(1_000)).toBe(5);
    expect(tierFromBalance(3_000)).toBe(6);
    expect(tierFromBalance(8_000)).toBe(7);
    expect(tierFromBalance(20_000)).toBe(8);
    expect(tierFromBalance(999_999)).toBe(8);
  });

  test("only a genuinely empty account sits at the bottom stage", () => {
    // The whole point of the retune. A child who saves up and buys the
    // thing lands on an empty account; the next coin has to visibly
    // move them, or the flattest stretch of the progression lands
    // exactly when they did the right thing.
    expect(tierFromBalance(0)).toBe(1);
    expect(tierFromBalance(50)).toBeGreaterThan(1);
    // One €5 allowance should be real progress, not one step.
    expect(tierFromBalance(500)).toBe(4);
  });

  test("stage falls again when money is spent", () => {
    // The reported bug: this used to stay put, because the stage was
    // derived from lifetime earnings.
    const afterSaving = tierFromBalance(8_000);
    const afterSpending = tierFromBalance(1_200);
    expect(afterSaving).toBe(7);
    expect(afterSpending).toBe(5);
    expect(afterSpending).toBeLessThan(afterSaving);
  });

  test("the best-ever badge survives spending", () => {
    const peak = tierFromBalance(8_000); // 7
    expect(effectiveBestTier(1_200, peak)).toBe(7);
    // The harshest real case: spent to zero, badge still holds.
    expect(effectiveBestTier(0, peak)).toBe(7);
  });

  test("a new high water mark overtakes a stale stored value", () => {
    // Right after a deposit the client hasn't persisted best_tier yet.
    expect(effectiveBestTier(20_000, 3)).toBe(8);
  });

  test("next threshold points at the next stage, null at the top", () => {
    expect(nextTierThreshold(0)).toBe(50);
    expect(nextTierThreshold(1_455)).toBe(3_000);
    expect(nextTierThreshold(20_000)).toBeNull();
  });
});

test.describe("next allowance prediction", () => {
  // Real values from a live account: €5 every 14 days, Fridays
  // (getUTCDay 5), last paid Friday 24 July 2026. This is the account
  // whose "missing" allowance turned out to be simply not due yet.
  const LIVE = { lastDue: "2026-07-24", since: "2026-01-01", intervalDays: 14, dayOfWeek: 5, monthDay: null };

  test("predicts the real account's next payment", () => {
    // 24 Jul + 14 days = 7 Aug, which is a Friday.
    expect(nextAllowanceDay(LIVE, "2026-08-03")).toBe("2026-08-07");
    expect(daysUntil("2026-08-07", "2026-08-03")).toBe(4);
  });

  test("does not pay on the intervening Friday", () => {
    // 31 July is a Friday but only 7 days after the last payment. The
    // prediction must skip it too, or a fortnightly allowance would look weekly.
    expect(nextAllowanceDay(LIVE, "2026-07-31")).toBe("2026-08-07");
    expect(allowanceDue(LIVE, "2026-07-31")).toBeNull();
  });

  test("weekly lands on the following configured weekday", () => {
    expect(nextAllowanceDay({ ...LIVE, intervalDays: 7 }, "2026-07-27")).toBe("2026-07-31");
  });

  test("an interval that isn't a multiple of 7 waits for the weekday", () => {
    // 10 days after Friday 24 Jul is Monday 3 Aug: the pay day is Friday 7 Aug.
    expect(nextAllowanceDay({ ...LIVE, intervalDays: 10 }, "2026-08-01")).toBe("2026-08-07");
  });

  test("an interval of a day still pays once per pay day, not every hour of it", () => {
    const s = { ...LIVE, intervalDays: 1 };
    expect(allowanceDue(s, "2026-07-24")).toBeNull();
    expect(nextAllowanceDay(s, "2026-07-24")).toBe("2026-07-31");
  });

  test("a never-paid account gets the next matching weekday", () => {
    expect(nextAllowanceDay({ ...LIVE, lastDue: null, since: "2026-08-03" }, "2026-08-03")).toBe("2026-08-07");
    expect(nextAllowanceDay({ ...LIVE, lastDue: null, since: null }, "2026-08-03")).toBe("2026-08-07");
  });

  test("an overdue allowance is due now, not in the past", () => {
    expect(nextAllowanceDay(LIVE, "2026-08-10")).toBe("2026-08-10");
    expect(allowanceDue(LIVE, "2026-08-10")).toBe("2026-08-07");
    // Four fortnights missed: one payment, for the latest of them.
    expect(allowanceDue(LIVE, "2026-09-20")).toBe("2026-09-18");
    expect(allowanceDue({ ...LIVE, lastDue: "2026-09-18" }, "2026-09-20")).toBeNull();
  });

  test("payment day itself reads as 0 days", () => {
    expect(nextAllowanceDay(LIVE, "2026-08-07")).toBe("2026-08-07");
    expect(daysUntil("2026-08-07", "2026-08-07")).toBe(0);
  });

  test("a schedule that names no day yields no prediction rather than a wrong one", () => {
    expect(nextAllowanceDay({ ...LIVE, dayOfWeek: 9 }, "2026-08-03")).toBeNull();
    expect(nextAllowanceDay({ ...LIVE, monthDay: 32 }, "2026-08-03")).toBeNull();
  });

  test("an account from before pay days were stored counts from the UTC day it was paid", () => {
    expect(allowanceSchedule({ allowance_day_of_week: 5, last_allowance_at: "2026-07-24T00:00:00.183Z" }).lastDue).toBe("2026-07-24");
  });

  test("monthly: the 31st is the last day of a shorter month, twelve times a year", () => {
    let s = { ...LIVE, lastDue: null as string | null, since: "2027-01-01", monthDay: 31 };
    const paid: string[] = [];
    for (let d = Date.UTC(2027, 0, 1); d <= Date.UTC(2027, 11, 31); d += 86_400_000) {
      const due = allowanceDue(s, new Date(d).toISOString().slice(0, 10));
      if (due) { paid.push(due); s = { ...s, lastDue: due }; }
    }
    expect(paid).toEqual([
      "2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31", "2027-06-30",
      "2027-07-31", "2027-08-31", "2027-09-30", "2027-10-31", "2027-11-30", "2027-12-31",
    ]);
  });
});
