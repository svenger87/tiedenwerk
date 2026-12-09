import { test, expect } from "@playwright/test";
import { formatAmount, formatEditableAmount, roundAmount, scaleFactor, shoppingQuantity } from "../src/lib/recipe-amount";

/**
 * Amounts on the recipe pages. Scaling a recipe printed "156,25 ml Rotwein",
 * "1,25 Packung" and "0,333 TL", and the shopping list received the same
 * unrounded numbers ("Milch 0.41 L"). The edit form read "1,5 kg" as 1 kg
 * and "½ TL" as nothing, because it ran parseFloat over a text field.
 */

test.describe("roundAmount: cooking", () => {
  const cases: [number, string | null, number][] = [
    [156.25, "ml", 160],
    [625, "g", 625], // a whole amount stays exactly as written
    [41.666, "g", 42],
    [7.5, "g", 7.5],
    [1250, "g", 1250],
    [0.41, "L", 0.4],
    [0.62, "kg", 0.6],
    [1.25, "Packung", 1.25],
    [0.333, "TL", 1 / 3],
    [0.3, "TL", 1 / 3], // nearest of quarters and thirds
    [1.2, "EL", 1.25],
    [5.4, "Stück", 5.5],
    [12.4, null, 12],
  ];
  for (const [value, unit, expected] of cases) {
    test(`${value} ${unit ?? ""} → ${expected}`, () => {
      expect(roundAmount(value, unit, "cook")).toBeCloseTo(expected, 6);
    });
  }
});

test.describe("roundAmount: shopping", () => {
  const cases: [number, string | null, number][] = [
    [1.25, "Packung", 2], // a pack is bought whole
    [1.25, "Stück", 2],
    [1.25, null, 2],
    [2, "Dose", 2],
    // Never less than the recipe needs: weights, volumes and spoons round up
    // to the next sensible step.
    [0.333, "TL", 0.5],
    [0.25, "TL", 0.25],
    [156.25, "ml", 160],
    [333.3, "g", 340],
    [1234.5, "g", 1300],
    [500, "g", 500],
    [0.41, "L", 0.45],
    [0.4, "L", 0.4],
    [0.35, "L", 0.35],
    [1.21, "kg", 1.3],
    [1.2, "kg", 1.2],
  ];
  for (const [value, unit, expected] of cases) {
    test(`${value} ${unit ?? ""} → ${expected}`, () => {
      expect(roundAmount(value, unit, "shop")).toBeCloseTo(expected, 6);
    });
  }
});

test("formatAmount writes the board's decimal mark and kitchen fractions", () => {
  expect(formatAmount(156.25, "ml", "de-DE")).toBe("160");
  expect(formatAmount(0.41, "L", "de-DE")).toBe("0,4");
  expect(formatAmount(0.41, "L", "en-GB")).toBe("0.4");
  expect(formatAmount(1.25, "Packung", "de-DE")).toBe("1 ¼");
  expect(formatAmount(0.5, "TL", "de-DE")).toBe("½");
  expect(formatAmount(0.333, "TL", "de-DE")).toBe("⅓");
  expect(formatAmount(2 / 3, "Tasse", "de-DE")).toBe("⅔");
  expect(formatAmount(3, "EL", "de-DE")).toBe("3");
  expect(formatAmount(7.5, "g", "de-DE")).toBe("7,5");
  // No grouping: "1.250 g" would read back as 1,25 g.
  expect(formatAmount(1250, "g", "de-DE")).toBe("1250");
  expect(formatAmount(null, "g", "de-DE")).toBe("");
  expect(formatAmount(0, "g", "de-DE")).toBe("");
});

test("formatEditableAmount is exact, so a line reads back as the stored value", () => {
  expect(formatEditableAmount(1.5, "de-DE")).toBe("1,5");
  expect(formatEditableAmount(1.5, "en-GB")).toBe("1.5");
  expect(formatEditableAmount(0.5, "de-DE")).toBe("½");
  expect(formatEditableAmount(1.25, "de-DE")).toBe("1 ¼");
  expect(formatEditableAmount(0.333, "de-DE")).toBe("⅓");
  expect(formatEditableAmount(0.125, "de-DE")).toBe("0,125");
  expect(formatEditableAmount(1250, "de-DE")).toBe("1250");
  expect(formatEditableAmount(156.25, "de-DE")).toBe("156,25");
});

test("scaleFactor never invents a serving count", () => {
  expect(scaleFactor(4, 8)).toBe(2);
  expect(scaleFactor(4, null)).toBe(1);
  expect(scaleFactor(null, 6)).toBe(1); // no servings on the recipe: nothing to scale from
  expect(scaleFactor(0, 6)).toBe(1);
});

test("formatEditableAmount reads a third stored with two decimals as a third", () => {
  // recipe_ingredients.quantity is numeric(10,2): "⅓ TL" comes back as 0.33.
  expect(formatEditableAmount(0.33, "de-DE")).toBe("⅓");
  expect(formatEditableAmount(0.67, "de-DE")).toBe("⅔");
  expect(formatEditableAmount(1.33, "de-DE")).toBe("1 ⅓");
  expect(formatEditableAmount(0.3, "de-DE")).toBe("0,3");
  expect(formatEditableAmount(0.35, "de-DE")).toBe("0,35");
});

test("shoppingQuantity: the one rule the page and the assistants share", () => {
  // 125 ml for 4, bought for 5: 156,25 → 160 ml; a pack for 4, for 5 → 2.
  expect(shoppingQuantity(125, "ml", 4, 5)).toBe(160);
  expect(shoppingQuantity(1, "Packung", 4, 5)).toBe(2);
  // A recipe that says nothing about servings is not scaled (was: "assume 4").
  expect(shoppingQuantity(300, "g", null, 2)).toBe(300);
  // No target: the recipe's own amount, rounded for buying.
  expect(shoppingQuantity(0.333, "L", 4, undefined)).toBe(0.35);
  // No quantity, or 0, is no quantity.
  expect(shoppingQuantity(null, "g", 4, 8)).toBeNull();
  expect(shoppingQuantity(0, "g", 4, 8)).toBeNull();
});
