import { test, expect } from "@playwright/test";
import {
  groupIngredients,
  ingredientToLine,
  lineToIngredient,
  linesFromRows,
  planIngredientSave,
  type IngredientRow,
} from "../src/lib/recipe-ingredient-line";

/**
 * The edit form's one-line-per-ingredient editor. Saving the old four-field
 * form deleted every ingredient and inserted what the fields held: "1,5 kg"
 * was stored as 1 kg, "½ TL" as no amount, "1/2 Bund" as 1 Bund, and every
 * group (15 → 0 on the Christmas biscuits) and shopping category (4 → 0 on
 * Grünkohl) was gone after a save that changed nothing.
 */

const row = (over: Partial<IngredientRow> & { id: string; name: string }): IngredientRow => ({
  quantity: null, unit: null, notes: null, group_name: null, category: null, sort_order: 0, ...over,
});

test.describe("a typed line reads like an imported one", () => {
  const cases: [string, number | null, string | null, string, string | null][] = [
    ["1,5 kg Kartoffeln, festkochend", 1.5, "kg", "Kartoffeln", "festkochend"],
    ["1.5 kg Kartoffeln", 1.5, "kg", "Kartoffeln", null],
    ["½ TL Salz", 0.5, "TL", "Salz", null],
    ["1/2 Bund Petersilie", 0.5, "Bund", "Petersilie", null],
    ["1 ¼ Tassen Mehl", 1.25, "Tasse", "Mehl", null],
    ["Salz und Pfeffer", null, null, "Salz und Pfeffer", null],
  ];
  for (const [line, quantity, unit, name, notes] of cases) {
    test(line, () => {
      expect(lineToIngredient(line)).toEqual({ name, quantity, unit, notes });
    });
  }

  test("a unit the parser does not know survives an edit through the row's old unit", () => {
    expect(lineToIngredient("3 Zehen Knoblauch", "Zehen")).toEqual({ name: "Knoblauch", quantity: 3, unit: "Zehen", notes: null });
    expect(lineToIngredient("3 Zehen Knoblauch")).toMatchObject({ name: "Zehen Knoblauch", unit: null });
  });
});

test("a stored row as a line, and back", () => {
  const rows: IngredientRow[] = [
    row({ id: "a", name: "Kartoffeln", quantity: 1.5, unit: "kg", notes: "festkochend" }),
    row({ id: "b", name: "Salz", quantity: 0.5, unit: "TL" }),
    row({ id: "c", name: "Mehl", quantity: 1250, unit: "g" }),
    row({ id: "d", name: "Pfeffer" }),
  ];
  expect(rows.map((r) => ingredientToLine(r, "de-DE"))).toEqual([
    "1,5 kg Kartoffeln, festkochend",
    "½ TL Salz",
    "1250 g Mehl",
    "Pfeffer",
  ]);
  for (const r of rows) {
    const back = lineToIngredient(ingredientToLine(r, "de-DE"));
    expect(back).toEqual({ name: r.name, quantity: r.quantity, unit: r.unit, notes: r.notes });
  }
  // English writes a decimal point, and reads it back the same.
  expect(ingredientToLine(rows[0], "en-GB")).toBe("1.5 kg Kartoffeln, festkochend");
  expect(lineToIngredient("1.5 kg Kartoffeln, festkochend").quantity).toBe(1.5);
});

const STORED: IngredientRow[] = [
  row({ id: "1", name: "Mehl", quantity: 250, unit: "g", group_name: "Vanillekipferl", sort_order: 0, category: "backen" }),
  row({ id: "2", name: "Zucker", quantity: 0.333, unit: "TL", group_name: "Vanillekipferl", sort_order: 1 }),
  row({ id: "3", name: "Mehl", quantity: 300, unit: "g", group_name: "Spitzbuben", sort_order: 2, category: "backen" }),
  row({ id: "4", name: "Grünkohl", quantity: 1, unit: "kg", notes: "frisch oder TK", sort_order: 3, category: "obst_gemuese" }),
];

test("loading and saving without a change writes nothing", () => {
  const plan = planIngredientSave(STORED, linesFromRows(STORED, "de-DE"), "de-DE");
  expect(plan).toEqual({ inserts: [], updates: [], deletes: [], unchanged: true });
});

test("odd stored numbering is left alone when the order did not change", () => {
  const odd = STORED.map((r, i) => ({ ...r, sort_order: i * 10 + 1 }));
  expect(planIngredientSave(odd, linesFromRows(odd, "de-DE"), "de-DE").unchanged).toBe(true);
});

test("an edited line updates only what changed, and keeps group and category", () => {
  const lines = linesFromRows(STORED, "de-DE");
  lines[0] = { ...lines[0], line: "1,5 kg Mehl" };
  const plan = planIngredientSave(STORED, lines, "de-DE");
  expect(plan.inserts).toEqual([]);
  expect(plan.deletes).toEqual([]);
  expect(plan.updates).toEqual([{ id: "1", patch: { quantity: 1.5, unit: "kg" } }]);
});

test("renaming drops the old shopping category; the group stays", () => {
  const lines = linesFromRows(STORED, "de-DE");
  lines[3] = { ...lines[3], line: "500 g Rosenkohl" };
  const plan = planIngredientSave(STORED, lines, "de-DE");
  expect(plan.updates).toEqual([
    { id: "4", patch: { name: "Rosenkohl", quantity: 500, unit: "g", notes: null, category: null } },
  ]);
});

test("a new line in a group is inserted there; a removed line is deleted; the rest renumbered", () => {
  const lines = linesFromRows(STORED, "de-DE");
  lines.splice(2, 0, { line: "2 Päckchen Vanillezucker", group: "Vanillekipferl" });
  lines.splice(4, 1); // Grünkohl, now at index 4
  const plan = planIngredientSave(STORED, lines, "de-DE");
  expect(plan.deletes).toEqual(["4"]);
  expect(plan.inserts).toEqual([
    { name: "Vanillezucker", quantity: 2, unit: "Packung", notes: null, group_name: "Vanillekipferl", category: null, sort_order: 2 },
  ]);
  expect(plan.updates).toEqual([{ id: "3", patch: { sort_order: 3 } }]);
});

test("empty lines are not saved", () => {
  const lines = [...linesFromRows(STORED, "de-DE"), { line: "   ", group: null }];
  expect(planIngredientSave(STORED, lines, "de-DE").unchanged).toBe(true);
});

test("groups are shown in order, a recipe without groups is one unnamed group", () => {
  expect(groupIngredients(STORED).map((g) => [g.group, g.items.map((i) => i.id)])).toEqual([
    ["Vanillekipferl", ["1", "2"]],
    ["Spitzbuben", ["3"]],
    [null, ["4"]],
  ]);
  expect(groupIngredients([STORED[3]]).length).toBe(1);
});
