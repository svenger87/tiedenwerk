import { expect, test } from "@playwright/test";
import { readFileSync } from "fs";
import { join } from "path";
import { avatarStage, isGrowthPoints, readGrowthPoints, tierFromPoints } from "../src/lib/pocket-money/points";
import { TIER_THRESHOLDS_POINTS } from "../src/lib/pocket-money/types";
import { creatureStage, justifiedTiers } from "../src/lib/creatures/stage";
import { floorsToKeep, type GrowingCreature } from "../src/lib/creatures/growth";
import { stageUpFor } from "../src/lib/pocket-money/creature-reactions";
import { codeOnly } from "./source-helpers";

/**
 * The family's own growth: how the setting is read, the stage it gives, the
 * and the floors that keep every creature where it is when the numbers rise.
 * The route is in creature-routes, the screens are in child-points-screens and
 * the tick is in creatures-core; growth-points-ui.spec.ts drives a stack.
 */

const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8");
const MINE = [20, 40, 80, 160, 320, 640, 1280];

test("the setting: seven whole numbers from 1, each above the last; anything else is the standard list", () => {
  expect(TIER_THRESHOLDS_POINTS).toEqual([0, 50, 150, 300, 600, 1000, 1600, 2500]);
  expect(readGrowthPoints(MINE)).toEqual([0, ...MINE]);
  for (const bad of [null, undefined, "20", [20, 40], [20, 40, 80, 160, 320, 640, 1280, 2560], [0, 40, 80, 160, 320, 640, 1280],
    [20, 20, 80, 160, 320, 640, 1280], [40, 20, 80, 160, 320, 640, 1280], [20.5, 40, 80, 160, 320, 640, 1280], ["20", 40, 80, 160, 320, 640, 1280]]) {
    expect(isGrowthPoints(bad), JSON.stringify(bad)).toBe(false);
    expect(readGrowthPoints(bad), JSON.stringify(bad)).toBe(TIER_THRESHOLDS_POINTS);
  }
});

test("the stage with the family's numbers: the tier, the next stage and the list the stages sheet draws", () => {
  const mine = readGrowthPoints(MINE);
  expect(tierFromPoints(100)).toBe(2);
  expect(tierFromPoints(100, mine)).toBe(4);
  const stage = avatarStage({ mode: "points", balanceCents: 0, earnedPoints: 100, storedBestTier: 1, pointThresholds: mine });
  expect([stage.tier, stage.next, stage.thresholds]).toEqual([4, { tier: 5, at: 160 }, mine]);
  // Left out: the standard numbers, as before.
  expect(avatarStage({ mode: "points", balanceCents: 0, earnedPoints: 100, storedBestTier: 1 }).next).toEqual({ tier: 3, at: 150 });
  // Never below best_tier; money follows the money.
  expect(avatarStage({ mode: "points", balanceCents: 0, earnedPoints: 0, storedBestTier: 5, pointThresholds: mine }).tier).toBe(5);
  const money = creatureStage({ creature: { grows_with: "money", best_tier: 1 }, account: { balance_cents: 0 }, earnedPoints: 5000, pointThresholds: mine });
  expect(money.mode).toBe("money");
  expect(creatureStage({ creature: { grows_with: "points", best_tier: 1 }, account: null, earnedPoints: 100, pointThresholds: mine }).tier).toBe(4);
  expect(justifiedTiers({ creature: { grows_with: "points", best_tier: 1 }, account: null, earnedPoints: 100, pointThresholds: mine })).toEqual({ seen: 4, best: 4 });
  // A tick's stage-up uses them too.
  expect(stageUpFor({ mode: "points", storedBestTier: 1, pointThresholds: mine }, 30, 15)).toEqual({ from: 2, to: 3 });
  expect(stageUpFor({ mode: "points", storedBestTier: 1 }, 30, 15)).toBeNull();
});

test("nobody shrinks: raising the numbers floors each creature growing with points at the stage it has", () => {
  const kid = (personId: string, earnedPoints: number, extra: Partial<GrowingCreature> = {}): GrowingCreature => ({
    personId, earnedPoints, creature: { grows_with: "points", best_tier: 1 }, account: null, ...extra,
  });
  const standard = TIER_THRESHOLDS_POINTS;
  const harder = readGrowthPoints([100, 300, 600, 1200, 2000, 3200, 5000]);
  const creatures = [
    kid("a", 160), // stage 3 now, stage 2 under the harder numbers
    kid("b", 20), // an egg either way
    kid("c", 2500), // stage 8 now, 6 then
    kid("d", 5000, { creature: { grows_with: "money", best_tier: 1 }, account: { balance_cents: 0 } }), // money: not ours
    kid("e", 160, { creature: { grows_with: "money", best_tier: 1 }, account: null }), // money with no account grows with points
    kid("f", 160, { creature: { grows_with: "points", best_tier: 3 } }), // already floored at 3
  ];
  expect(floorsToKeep(creatures, standard, harder)).toEqual([
    { personId: "a", tier: 3 }, { personId: "c", tier: 8 }, { personId: "e", tier: 3 },
  ]);
  // Lowering them: nobody to keep; they grow.
  expect(floorsToKeep(creatures, standard, readGrowthPoints(MINE))).toEqual([]);
});

// Its floor walks by the clock and the screen's width, which only a browser has; the other screens are rendered in child-points-screens.spec.ts.
test("the creatures walking on Home use the family's numbers", () => {
  const src = codeOnly(read("src/components/creatures-on-home.tsx"));
  expect(src).toContain("const pointThresholds = useGrowthPoints();");
  const calls = src.split("creatureStage(").slice(1);
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) expect(call.slice(0, call.indexOf("})"))).toContain("pointThresholds");
});

test("every string is there in every language", () => {
  for (const lang of ["en", "de", "fr"]) {
    const m = JSON.parse(read(`messages/${lang}.json`));
    const c = m.settings.creatures;
    for (const k of ["growthLabel", "growthHint", "growthHatch", "growthStage", "growthAria", "growthInvalid", "growthReset", "growthKept"]) {
      expect(c[k], `${lang} ${k}`).toBeTruthy();
    }
    expect(c.growthStage, lang).toContain("{n}");
    expect(c.growthKept, lang).toContain("{count, plural,");
    expect(m.settingsSearch.keywords.creatures_growth, lang).toBeTruthy();
  }
});
