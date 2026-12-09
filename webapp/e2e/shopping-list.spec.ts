import { test, expect } from "@playwright/test";
import {
  SHOP_ORDER,
  groupByShopOrder,
  stepFor,
  stepAmount,
  canStepDown,
  formatAmount,
  parseAmountInput,
  itemFromInput,
  restoredRowForUndo,
  unitMessageId,
} from "../src/lib/shopping-list";
import { planBringSync, type SyncShoppingRow } from "../src/lib/bring-sync";

/**
 * The rules behind the shopping list on /shopping and /einkaufen, as pure
 * functions: the order categories come in, what the amount steps in the item
 * sheet do, how an amount is written and read back, what a typed line becomes,
 * and what an undo puts back.
 *
 * Every case here was a bug on the pages before this file existed:
 *   - categories came in the order of the newest item in them, so adding
 *     "Eier" moved Milchprodukte from last to first while somebody shopped;
 *   - minus on an item without an amount, or on 0,4 kg, deleted it, and plus
 *     made 500 g into 501 g;
 *   - "0.4 kg" and "2.5" were written with a dot in German;
 *   - "3 Eier", retyped to "Eier", was still saved as 3 Stück;
 *   - an undo after deleting a Bring!-linked item put it back still linked,
 *     and the next sync ticked it off as bought in Bring!.
 */

let seq = 0;
const item = (category: string | null, over: Record<string, unknown> = {}) => ({
  id: `i-${++seq}`,
  name: `item ${seq}`,
  category,
  checked: false,
  created_at: new Date(Date.UTC(2026, 11, 9, 8, 0, seq)).toISOString(),
  ...over,
});

test.describe("categories in shop order", () => {
  test("Obst & Gemüse comes first, and every known category has a place", () => {
    expect(SHOP_ORDER[0]).toBe("obst_gemuese");
    expect(SHOP_ORDER[SHOP_ORDER.length - 1]).toBe("sonstiges");
    expect(new Set(SHOP_ORDER).size).toBe(SHOP_ORDER.length);
  });

  test("the order follows the shop, not the newest item", () => {
    // Newest first, the way the list loads.
    const items = [item("milchprodukte"), item("sonstiges"), item("obst_gemuese"), item("getraenke")].reverse();
    const keys = groupByShopOrder(items).map((g) => g.category);
    expect(keys).toEqual([...keys].sort((a, b) => SHOP_ORDER.indexOf(a) - SHOP_ORDER.indexOf(b)));
    expect(keys[0]).toBe("obst_gemuese");
  });

  test("adding an item never moves a category", () => {
    const before = [item("obst_gemuese"), item("getraenke"), item("milchprodukte")];
    const after = [item("milchprodukte", { name: "Eier" }), ...before];
    expect(groupByShopOrder(after).map((g) => g.category)).toEqual(groupByShopOrder(before).map((g) => g.category));
  });

  test("an unknown or missing category is Sonstiges", () => {
    const groups = groupByShopOrder([item(null), item("gibtsnicht")]);
    expect(groups).toHaveLength(1);
    expect(groups[0].category).toBe("sonstiges");
    expect(groups[0].items).toHaveLength(2);
  });

  test("open items first, each in the order it was added", () => {
    const a = item("vorrat", { name: "a" });
    const b = item("vorrat", { name: "b", checked: true });
    const c = item("vorrat", { name: "c" });
    expect(groupByShopOrder([c, b, a])[0].items.map((i) => i.name)).toEqual(["a", "c", "b"]);
  });

  test("ticked items can be left out, and an all-ticked category with them", () => {
    const groups = groupByShopOrder([item("vorrat", { checked: true }), item("fleisch")], { includeChecked: false });
    expect(groups.map((g) => g.category)).toEqual(["fleisch"]);
  });
});

test.describe("amount steps fit the unit", () => {
  test("a step is one piece, 100 g or ml, half a kilo or litre", () => {
    expect(stepFor("Stück")).toBe(1);
    expect(stepFor(null)).toBe(1);
    expect(stepFor("Packung")).toBe(1);
    expect(stepFor("g")).toBe(100);
    expect(stepFor("ml")).toBe(100);
    expect(stepFor("kg")).toBe(0.5);
    expect(stepFor("L")).toBe(0.5);
  });

  test("plus on 500 g is 600 g, not 501 g", () => {
    expect(stepAmount(500, "g", 1)).toBe(600);
    expect(stepAmount(500, "g", -1)).toBe(400);
  });

  test("an amount between steps moves to the next step, not by a whole step", () => {
    expect(stepAmount(0.4, "kg", 1)).toBe(0.5);
    expect(stepAmount(1.2, "kg", -1)).toBe(1);
    expect(stepAmount(2.5, "kg", 1)).toBe(3);
  });

  test("nothing is ever stepped down to zero", () => {
    expect(canStepDown(0.4, "kg")).toBe(false);
    expect(stepAmount(0.4, "kg", -1)).toBe(0.4);
    expect(canStepDown(1, "Stück")).toBe(false);
    expect(stepAmount(1, "Stück", -1)).toBe(1);
    expect(canStepDown(null, null)).toBe(false);
    expect(stepAmount(null, null, -1)).toBeNull();
  });

  test("plus on an item without an amount starts at one step", () => {
    expect(stepAmount(null, null, 1)).toBe(1);
    expect(stepAmount(null, "g", 1)).toBe(100);
    expect(stepAmount(null, "kg", 1)).toBe(0.5);
  });
});

test.describe("amounts in the family's language", () => {
  test("German decimals use a comma", () => {
    expect(formatAmount(0.4, "kg", "de-DE")).toBe("0,4 kg");
    expect(formatAmount(2.5, null, "de-DE")).toBe("2,5");
    expect(formatAmount(1.25, "L", "de-DE")).toBe("1,25 L");
    expect(formatAmount(500, "g", "de-DE")).toBe("500 g");
  });

  test("English keeps the dot", () => {
    expect(formatAmount(0.4, "kg", "en-GB")).toBe("0.4 kg");
  });

  test("no amount writes nothing", () => {
    expect(formatAmount(null, "kg", "de-DE")).toBeNull();
    expect(formatAmount(0, null, "de-DE")).toBeNull();
  });

  test("a unit word comes from the caller, so it can be translated and counted", () => {
    const word = (id: string, count: number) => `${id}:${count}`;
    expect(formatAmount(12, "Flasche", "de-DE", word)).toBe("12 bottle:12");
    // A unit nobody has a word for is written as it was stored.
    expect(formatAmount(2, "Stück + 1 Packung", "de-DE", word)).toBe("2 Stück + 1 Packung");
  });

  test("the stored German units all have a message id", () => {
    for (const unit of ["Stück", "kg", "g", "L", "ml", "Packung", "Dose", "Flasche", "Glas", "Bund", "Scheiben", "EL", "TL"]) {
      expect(unitMessageId(unit), unit).toMatch(/^[a-z]+$/);
    }
    expect(unitMessageId("Kiste")).toBeNull();
  });

  test("what a person types into the amount field is read with either mark", () => {
    expect(parseAmountInput("0,4")).toEqual({ ok: true, value: 0.4 });
    expect(parseAmountInput("2.5")).toEqual({ ok: true, value: 2.5 });
    expect(parseAmountInput(" 12 ")).toEqual({ ok: true, value: 12 });
    expect(parseAmountInput("")).toEqual({ ok: true, value: null });
    expect(parseAmountInput("abc").ok).toBe(false);
    expect(parseAmountInput("-1").ok).toBe(false);
    expect(parseAmountInput("0").ok).toBe(false);
  });
});

test.describe("a typed line becomes one item", () => {
  test("'3 Eier' is three, and 'Eier' on its own has no amount", () => {
    expect(itemFromInput("3 Eier")).toMatchObject({ name: "Eier", quantity: 3, unit: "Stück" });
    // The add form used to keep the 3 from the first parse.
    expect(itemFromInput("Eier")).toMatchObject({ name: "Eier", quantity: null, unit: null, notes: null });
  });

  test("the category is guessed from the name", () => {
    expect(itemFromInput("2kg Kartoffeln Bio")).toMatchObject({
      name: "Kartoffeln",
      quantity: 2,
      unit: "kg",
      notes: "Bio",
      category: "obst_gemuese",
    });
  });

  test("an empty line is nothing", () => {
    expect(itemFromInput("   ")).toBeNull();
  });
});

test.describe("undo after a delete", () => {
  const linked: SyncShoppingRow & { family_id: string; category: string; _syncStatus: string } = {
    id: "milk",
    family_id: "f",
    name: "Milch",
    checked: false,
    category: "milchprodukte",
    quantity: 2,
    unit: "L",
    notes: null,
    bring_item_id: "Milch",
    bring_checked: false,
    bring_list_id: "list-1",
    bring_spec: "2 L",
    _syncStatus: "synced",
  };

  test("the item comes back without its Bring! link and without the offline fields", () => {
    const row = restoredRowForUndo(linked);
    expect(row).toMatchObject({ id: "milk", name: "Milch", quantity: 2, unit: "L" });
    expect(row).toMatchObject({ bring_item_id: null, bring_checked: null, bring_list_id: null, bring_spec: null });
    expect(row).not.toHaveProperty("_syncStatus");
  });

  test("the next sync puts it back on Bring! instead of ticking it off", () => {
    // The page had already taken it off Bring!, and the delete left a removal behind.
    const plan = planBringSync({ purchase: [], rows: [restoredRowForUndo(linked)], removed: ["Milch"], push: true });
    expect(plan.updates.find((u) => u.patch.checked === true)).toBeUndefined();
    expect(plan.bringAdd).toEqual([{ name: "Milch", specification: "2 L" }]);
  });

  test("with the link kept, the sync ticked it off (the bug)", () => {
    const plan = planBringSync({ purchase: [], rows: [linked], removed: ["Milch"], push: true });
    expect(plan.updates).toContainEqual({ id: "milk", patch: { checked: true, bring_checked: true } });
  });

  test("one-way sync leaves the restored item on the list", () => {
    const plan = planBringSync({ purchase: [], rows: [restoredRowForUndo(linked)], push: false });
    expect(plan.updates).toEqual([]);
    expect(plan.bringAdd).toEqual([]);
  });
});
