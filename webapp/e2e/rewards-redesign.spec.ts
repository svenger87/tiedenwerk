import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { codeOnly } from "./source-helpers";
import { pointTotals, pointsMissing } from "../src/lib/pocket-money/points";
import {
  decideErrorKey,
  redeemErrorKey,
  requestDay,
  rewardCardState,
  withdrawErrorKey,
} from "../src/lib/pocket-money/reward-requests";
import { withdrawRedemption, type WithdrawStore } from "../src/lib/pocket-money/rewards";
import { shopSuggestions } from "../src/lib/pocket-money/creatures/shop";
import { DECISION_UNLOCK_TTL_S, decisionUnlockUntil } from "../src/lib/settings-pin";

/**
 * The Rewards page redesign (page audit 2026-12-09): the points a child can
 * actually spend, what a reward still needs with owed points counted, the
 * request list's days and messages, and a child's withdrawal of a waiting
 * request. No stack: rewards-withdraw-live.spec.ts proves the database half,
 * the PIN on a decision and the race against an approval.
 */

const ROOT = join(__dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const LOCALES = ["de", "en", "fr", "zh"] as const;
const messages = Object.fromEntries(LOCALES.map((l) => [l, JSON.parse(read(`messages/${l}.json`))])) as Record<string, any>;

test.describe("the points a child sees", () => {
  // Lena (the audit's seed): 340 earned, 30 spent on a reward, 85 in the shop, 40 waiting.
  const lena = pointTotals(
    340,
    [{ cost_points: 30, status: "approved" }, { cost_points: 40, status: "pending" }, { cost_points: 60, status: "denied" }],
    [{ cost: 25 }, { cost: 60 }],
  );
  // Emma: 80 earned, a 100-point reward approved: 20 owed.
  const emma = pointTotals(80, [{ cost_points: 100, status: "approved" }]);

  test("the big number is what can be spent now, with what waits for a parent beside it", () => {
    expect(lena).toMatchObject({ balance: 225, pending: 40, available: 185, owed: 0 });
    // The panel shows `available`, not `balance`: 225 was the number a child could not add up to the cards.
    const panel = codeOnly(read("src/components/pocket-money/rewards-panel.tsx"));
    expect(panel).toMatch(/data-testid="points-balance"[\s\S]{0,200}\{totals\.available\}/);
    expect(panel).not.toMatch(/\{totals\.balance\}/);
  });

  test("what a reward still needs counts the points owed", () => {
    expect(emma).toMatchObject({ balance: 0, available: 0, owed: 20 });
    // "Eis essen gehen" (30): she must collect 50, not 30.
    expect(pointsMissing(emma, 30)).toBe(50);
    expect(pointsMissing(lena, 30)).toBe(0);
    expect(pointsMissing(lena, 500)).toBe(315);
    expect(pointsMissing(pointTotals(25, []), 30)).toBe(5);
    // Owed and pending together: the pending hold is part of what is short.
    expect(pointsMissing(pointTotals(10, [{ cost_points: 40, status: "approved" }, { cost_points: 5, status: "pending" }]), 10)).toBe(40);
  });

  test("the shop counts owed points the same way", () => {
    const shop = codeOnly(read("src/components/pocket-money/creature-shop.tsx"));
    expect(shop).toContain("pointsMissing(totals, price(item))");
    expect(shop).not.toContain("price(item) - totals.available");
  });

  test("a reward card: asked already, enough, or how many more", () => {
    const pending = new Set(["r-asked"]);
    expect(rewardCardState({ id: "r-asked", cost_points: 10 }, lena, pending)).toEqual({ kind: "requested" });
    expect(rewardCardState({ id: "r-ice", cost_points: 30 }, lena, pending)).toEqual({ kind: "affordable" });
    expect(rewardCardState({ id: "r-park", cost_points: 500 }, lena, pending)).toEqual({ kind: "missing", count: 315 });
    expect(rewardCardState({ id: "r-ice", cost_points: 30 }, emma, pending)).toEqual({ kind: "missing", count: 50 });
  });
});

test.describe("the Shop card", () => {
  test("three ideas: not owned, affordable first, one per slot before a second from the same", () => {
    const ideas = shopSuggestions(new Set(["cap", "starry_sky"]), {}, 185);
    expect(ideas.map((i) => i.id)).toEqual(["heart_glasses", "scarf", "headphones"]);
    expect(new Set(ideas.map((i) => i.slot)).size).toBe(3);
    // Nothing affordable: the nearest first.
    expect(shopSuggestions(new Set(), {}, 0).map((i) => i.id)).toEqual(["heart_glasses", "scarf", "cap"]);
    // The family's own prices count.
    expect(shopSuggestions(new Set(), { outer_space: 1 }, 0)[0].id).toBe("outer_space");
  });

  test("the page: a card, and the whole shop in a sheet placed like the HA detail sheet", () => {
    const page = codeOnly(read("src/app/rewards/page.tsx"));
    expect(page).toContain("<ShopCard");
    expect(page).toMatch(/<DialogContent[\s\S]*?\$\{BOTTOM_SHEET\} \$\{DOCKED_PANEL\}[\s\S]*?<CreatureShop/);
    const ha = codeOnly(read("src/components/home-assistant/entity-detail-sheet.tsx"));
    expect(ha).toContain('from "@/components/ui/sheet-placement"');
    expect(ha).toContain("${BOTTOM_SHEET} ${DOCKED_PANEL}");
  });
});

test.describe("the request list", () => {
  const tz = "Europe/Berlin";
  const now = new Date("2026-12-09T07:30:00Z"); // 08:30 in Berlin

  test("days by the family's calendar", () => {
    expect(requestDay("2026-12-09T06:00:00Z", now, tz)).toEqual({ kind: "today" });
    expect(requestDay("2026-12-08T17:00:00Z", now, tz)).toEqual({ kind: "yesterday" });
    // 23:30 UTC on the 8th is 00:30 on the 9th in Berlin: today there.
    expect(requestDay("2026-12-08T23:30:00Z", now, tz)).toEqual({ kind: "today" });
    const older = requestDay("2026-11-28T15:00:00Z", now, tz);
    expect(older.kind).toBe("date");
  });

  test("an error a child cannot fix by trying again says what happened", () => {
    expect(redeemErrorKey("no_reward")).toBe("rewardGone");
    expect(redeemErrorKey("no_creature")).toBe("rewardNoCreature");
    expect(redeemErrorKey("insufficient_points")).toBe("rewardNotEnoughPoints");
    expect(redeemErrorKey("redeem: 500")).toBe("rewardRequestFailed");
    expect(withdrawErrorKey("already_decided")).toBe("requestAnsweredMeanwhile");
    expect(withdrawErrorKey("not found")).toBe("requestAnsweredMeanwhile");
    expect(withdrawErrorKey("withdraw: 500")).toBe("requestWithdrawFailed");
    expect(decideErrorKey("pin_not_entered")).toBeNull();
    expect(decideErrorKey("pin_required")).toBeNull();
    expect(decideErrorKey("already_decided")).toBe("requestAnsweredMeanwhile");
    expect(decideErrorKey("insufficient_points")).toBe("decideNotEnoughPoints");
    expect(decideErrorKey("decide: 500")).toBe("decideFailed");
  });
});

test.describe("withdrawing a waiting request", () => {
  const ID = "c1a0de00-0010-4000-8000-00000000bbbb";
  const FAM = "c1a0de00-0010-4000-8000-00000000ffff";

  function store(rows: Map<string, string>): WithdrawStore & { pushesDropped: string[] } {
    const pushesDropped: string[] = [];
    return {
      pushesDropped,
      deletePending: async (familyId, id) => {
        if (familyId !== FAM || rows.get(id) !== "pending") return false;
        rows.delete(id);
        return true;
      },
      statusOf: async (familyId, id) => (familyId === FAM ? rows.get(id) ?? null : null),
      cancelRequestPush: async (_f, id) => {
        pushesDropped.push(id);
      },
    };
  }

  test("pending: gone, once; the parents' push that has not gone out is dropped", async () => {
    const rows = new Map([[ID, "pending"]]);
    const s = store(rows);
    expect(await withdrawRedemption(s, { familyId: FAM, redemptionId: ID })).toEqual({ status: 200, body: { ok: true } });
    expect(rows.has(ID)).toBe(false);
    expect(s.pushesDropped).toEqual([ID]);
    // A second tap: nothing left to give back.
    expect((await withdrawRedemption(s, { familyId: FAM, redemptionId: ID })).status).toBe(404);
    expect(s.pushesDropped).toEqual([ID]);
  });

  test("answered already: 409 and nothing changes", async () => {
    for (const status of ["approved", "denied"]) {
      const rows = new Map([[ID, status]]);
      expect(await withdrawRedemption(store(rows), { familyId: FAM, redemptionId: ID })).toEqual({ status: 409, body: { error: "already_decided", status } });
      expect(rows.get(ID)).toBe(status);
    }
  });

  test("another family's request is the same 404 as none", async () => {
    const rows = new Map([[ID, "pending"]]);
    expect((await withdrawRedemption(store(rows), { familyId: "c1a0de00-0010-4000-8000-000000000000", redemptionId: ID })).status).toBe(404);
    expect(rows.get(ID)).toBe("pending");
  });

  test("an id that is not a uuid never reaches the database", async () => {
    const calls: string[] = [];
    const spy: WithdrawStore = {
      deletePending: async () => (calls.push("delete"), true),
      statusOf: async () => (calls.push("status"), null),
      cancelRequestPush: async () => void calls.push("push"),
    };
    expect((await withdrawRedemption(spy, { familyId: FAM, redemptionId: "1 or 1=1" })).status).toBe(404);
    expect(calls).toEqual([]);
  });

  test("the route: a session, no PIN, the family from the session, one DELETE that matches only a pending row", () => {
    const route = codeOnly(read("src/app/api/rewards/redemptions/[id]/withdraw/route.ts"));
    expect(route).toContain("const auth = await requireSession(request);");
    expect(route).not.toContain("requireSettingsUnlock");
    expect(route).toContain("familyId: auth.session.familyId,");
    expect(route).toMatch(/\.delete\(\)\s*\.eq\("id", redemptionId\)\s*\.eq\("family_id", familyId\)\s*\.eq\("status", "pending"\)/);
    // Its own file, not a DELETE beside the parent's PATCH: the PIN scan reads that file as wholly the parent's.
    const decide = codeOnly(read("src/app/api/rewards/redemptions/[id]/route.ts"));
    expect(decide).not.toMatch(/export async function (DELETE|POST)/);
    expect(decide).toMatch(/const locked = await requireSettingsUnlock\(auth\.session\);\s*if \(locked\) return locked;/);
  });
});

test.describe("deciding on the Rewards page", () => {
  test("asks for the PIN before every decision, and the server checks it again", () => {
    const panel = codeOnly(read("src/components/pocket-money/rewards-panel.tsx"));
    // The client asks first, always: a server unlock left by a parent's Settings visit on the
    // same wall screen must not let a child's tap through without the PIN being typed.
    expect(panel).toMatch(/await askPin\(\)[\s\S]{0,400}decide\.mutateAsync/);
    expect(read("src/app/api/rewards/redemptions/[id]/route.ts")).toContain("requireSettingsUnlock");
  });
});

test.describe("a PIN typed for a decision opens that decision, not Settings (review B1)", () => {
  const retry = () => codeOnly(read("src/components/settings/settings-pin-retry.tsx"));

  test("the screen: the Rewards prompt asks with scope 'decision' and leaves no browser unlock behind", () => {
    const src = retry();
    const prompt = src.slice(src.indexOf("export function useSettingsPinPrompt"), src.indexOf("function SettingsPinDialog"));
    expect(prompt).toContain('scope="decision"');
    // Settings' own retry (useSettingsPinRetry) keeps the default: it unlocks Settings, as before.
    const settingsRetry = src.slice(src.indexOf("export function useSettingsPinRetry"), src.indexOf("export function useSettingsPinPrompt"));
    expect(settingsRetry).not.toContain("scope=");
    const dialog = src.slice(src.indexOf("function SettingsPinDialog"));
    // grantUnlock (the browser's settings unlock) only for scope "settings".
    expect(dialog).toMatch(/if \(scope === "settings"\) grantUnlock\(familyId\)/);
    expect(dialog.match(/grantUnlock\(/g)).toHaveLength(1);
    expect(dialog).toMatch(/action: "verify", pin, \.\.\.\(scope === "decision" \? \{ scope \} : \{\}\)/);
  });

  test("the server: a 'decision' verify unlocks for a minute and never shortens a longer unlock", () => {
    const now = new Date("2026-12-09T10:00:00Z");
    expect(DECISION_UNLOCK_TTL_S).toBe(60);
    expect(decisionUnlockUntil(null, now)).toBe("2026-12-09T10:01:00.000Z");
    expect(decisionUnlockUntil("2026-12-09T09:59:00Z", now)).toBe("2026-12-09T10:01:00.000Z");
    // A parent's Settings window (15 minutes) is kept as it is.
    expect(decisionUnlockUntil("2026-12-09T10:12:00Z", now)).toBeNull();
    const route = codeOnly(read("src/app/api/pin/route.ts"));
    expect(route).toMatch(/body\?\.scope === "decision"[\s\S]*?decisionUnlockUntil\(auth\.session\.settingsUnlockedUntil\)[\s\S]*?unlockSettingsUntil\(auth\.session\.sessionId, until\)[\s\S]*?else \{\s*await unlockSettings\(auth\.session\.sessionId\)/);
  });

  test("a pin_required from the route asks for the PIN again instead of a generic error", () => {
    const panel = codeOnly(read("src/components/pocket-money/rewards-panel.tsx"));
    expect(panel).toMatch(/errorCode\(err\) !== "pin_required" \|\| !\(await askPin\(\{ force: true \}\)\)/);
  });
});

test.describe("the same number on Home (review S2)", () => {
  test("a child's profile tile shows the points free to spend, not the balance with waiting points in it", () => {
    const tile = codeOnly(read("src/components/widgets/family-members.tsx"));
    expect(tile).toMatch(/value: totalsFor\(selectedPerson\.id\)\.available,\s*spendable: true/);
  });
});

test.describe("copy", () => {
  test("the empty catalogue's link names the page it opens, in every language", () => {
    for (const l of LOCALES) {
      const pm = messages[l].pocketMoney;
      expect(pm.rewardsEmptyLink, l).toContain(messages[l].rewardsPage.emptyCta);
    }
    expect(codeOnly(read("src/components/pocket-money/rewards-panel.tsx"))).toContain('href="/settings/creatures#rewards"');
  });

  test("every new string is in all four languages", () => {
    const keys = (o: Record<string, unknown>, prefix = ""): string[] =>
      Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`]));
    const fresh = [
      "pocketMoney.pointsFree", "pocketMoney.pointsWaiting", "pocketMoney.requestsHeading", "pocketMoney.requestWaitingToday",
      "pocketMoney.requestWaitingYesterday", "pocketMoney.requestWaitingSince", "pocketMoney.requestApprovedOn",
      "pocketMoney.requestDeniedOn", "pocketMoney.requestApprovedToday", "pocketMoney.requestDeniedToday",
      "pocketMoney.requestApprovedYesterday", "pocketMoney.requestDeniedYesterday",
      "pocketMoney.withdraw", "pocketMoney.withdrawAria", "pocketMoney.withdrawn",
      "pocketMoney.approveShort", "pocketMoney.decidePinDescription", "pocketMoney.denyShort", "pocketMoney.approveAria", "pocketMoney.denyAria", "pocketMoney.parentsOnly",
      "pocketMoney.requestApproved", "pocketMoney.requestDenied", "pocketMoney.requestAnsweredMeanwhile", "pocketMoney.requestWithdrawFailed",
      "pocketMoney.decideNotEnoughPoints", "pocketMoney.decideFailed", "pocketMoney.rewardRequestedBadge", "pocketMoney.rewardGone",
      "pocketMoney.rewardNoCreature", "pocketMoney.loadFailed", "pocketMoney.rewardsLoadFailed",
      "rewardsPage.shopCardTitle", "rewardsPage.shopCardWearing", "rewardsPage.shopCardIdeas", "rewardsPage.shopSeeAll",
      "rewardsPage.shopSheetTitle", "rewardsPage.loadFailed", "rewardsPage.festiveCovers", "rewardsPage.festiveOff",
      "rewardsPage.festiveCoversNow", "rewardsPage.festiveOffFailed",
    ];
    for (const l of LOCALES) {
      const have = new Set(keys(messages[l]));
      expect(fresh.filter((k) => !have.has(k)), l).toEqual([]);
    }
  });
});
