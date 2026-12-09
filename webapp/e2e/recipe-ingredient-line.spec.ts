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
    // A German thousands dot on grams and millilitres; on kilos and litres a
    // dot is a decimal point (nobody buys 1250 kg).
    ["1.000 g Mehl", 1000, "g", "Mehl", null],
    ["1.500 ml Wasser", 1500, "ml", "Wasser", null],
    ["1.250 kg Kartoffeln", 1.25, "kg", "Kartoffeln", null],
    ["0.250 l Milch", 0.25, "L", "Milch", null],
    // Common German units the parser did not know: they ended up in the name,
    // and "Zehe Knoblauch" never merged with "Knoblauch" on the list.
    ["2 Zehen Knoblauch", 2, "Zehe", "Knoblauch", null],
    ["1 Zehe Knoblauch", 1, "Zehe", "Knoblauch", null],
    ["1 Msp. Muskat", 1, "Msp.", "Muskat", null],
    ["1 Messerspitze Zimt", 1, "Msp.", "Zimt", null],
    ["1 Pck. Vanillezucker", 1, "Packung", "Vanillezucker", null],
    ["2 Pkt. Backpulver", 2, "Packung", "Backpulver", null],
    ["2 Stangen Lauch", 2, "Stange", "Lauch", null],
    ["3 Zweige Thymian", 3, "Zweig", "Thymian", null],
    ["4 Blatt Gelatine", 4, "Blatt", "Gelatine", null],
    ["1 Würfel Hefe", 1, "Würfel", "Hefe", null],
    ["1 Kopf Salat", 1, "Kopf", "Salat", null],
    ["1 Knolle Fenchel", 1, "Knolle", "Fenchel", null],
    ["1 Handvoll Rucola", 1, "Handvoll", "Rucola", null],
    ["5 Tropfen Zitronensaft", 5, "Tropfen", "Zitronensaft", null],
    ["1 Schuss Sahne", 1, "Schuss", "Sahne", null],
    ["2 Stiele Basilikum", 2, "Stiel", "Basilikum", null],
    ["1 Beutel Tee", 1, "Beutel", "Tee", null],
    // …and a word that only starts like one is still a name.
    ["2 Zweiggurken", 2, null, "Zweiggurken", null],
  ];
  for (const [line, quantity, unit, name, notes] of cases) {
    test(line, () => {
      expect(lineToIngredient(line)).toEqual({ name, quantity, unit, notes });
    });
  }

  test("a unit the parser does not know survives an edit through the row's old unit", () => {
    expect(lineToIngredient("3 Kugeln Eis", "Kugeln")).toEqual({ name: "Eis", quantity: 3, unit: "Kugeln", notes: null });
    expect(lineToIngredient("3 Kugeln Eis")).toMatchObject({ name: "Kugeln Eis", unit: null });
  });

  test("a stored spelling of a known unit is kept when its line is edited", () => {
    expect(lineToIngredient("4 Zehen Knoblauch", "Zehen")).toMatchObject({ unit: "Zehen", name: "Knoblauch" });
    expect(lineToIngredient("2 Pck. Vanillezucker", "Pck.")).toMatchObject({ unit: "Pck." });
    // A different unit typed over it is the new unit.
    expect(lineToIngredient("20 g Knoblauch", "Zehen")).toMatchObject({ unit: "g" });
  });

  test("a note of 50 characters or more stays the note when its line is edited", () => {
    const note = "am besten vom Markt, sonst aus dem Glas, gut abgetropft";
    expect(note.length).toBeGreaterThanOrEqual(50);
    expect(lineToIngredient(`300 g Artischocken, ${note}`, "g", note)).toEqual({
      name: "Artischocken", quantity: 300, unit: "g", notes: note,
    });
    // Without the old note to go by, a long tail is still read as part of the name (as an import reads it).
    expect(lineToIngredient(`300 g Artischocken, ${note}`).notes).toBeNull();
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
