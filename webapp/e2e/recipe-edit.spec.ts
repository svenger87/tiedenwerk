import { test, expect } from "@playwright/test";
import { formFromRecipe, minutes, recipeChanges, type RecipeFormValues } from "../src/lib/recipe-edit";
import type { RecipeWithIngredients } from "../src/types/database";

/**
 * The edit page's save: only what the user changed, so loading a recipe and
 * saving it untouched writes nothing (owner answer 2: the row stays identical).
 */

function recipe(overrides: Partial<RecipeWithIngredients> = {}): RecipeWithIngredients {
  return {
    id: "r1",
    family_id: "f1",
    title: "Overnight Oats",
    description: "Zum Frühstück.\n",
    image_url: null,
    source_url: null,
    source_domain: null,
    servings: null,
    prep_time_minutes: 5,
    cook_time_minutes: 0,
    total_time_minutes: 5,
    difficulty: null,
    instructions: [{ step: 1, text: "Alles mischen." }],
    is_favorite: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ingredients: [
      { id: "i1", recipe_id: "r1", name: "Haferflocken", quantity: 50, unit: "g", notes: null, group_name: null, category: null, sort_order: 0 },
    ],
    tags: [],
    ...overrides,
  } as unknown as RecipeWithIngredients;
}

const edit = (r: RecipeWithIngredients, change: (v: RecipeFormValues) => Partial<RecipeFormValues>) => {
  const before = formFromRecipe(r, "de-DE");
  const now = { ...before, ...change(before) };
  return recipeChanges(r, before, now, "de-DE");
};

test("an untouched recipe with a 0 cook time and an untrimmed description writes nothing", () => {
  const r = recipe();
  expect(formFromRecipe(r, "de-DE").cookTime).toBe("0");
  expect(edit(r, () => ({}))).toEqual({});
});

test("an untouched title with surrounding spaces and an empty description write nothing", () => {
  expect(edit(recipe({ title: " Suppe ", description: "" }), () => ({}))).toEqual({});
});

test("a total that was the sum follows prep and cook", () => {
  const r = recipe({ prep_time_minutes: 10, cook_time_minutes: 20, total_time_minutes: 30 });
  expect(edit(r, () => ({ prepTime: "15" }))).toEqual({ prep_time_minutes: 15, total_time_minutes: 35 });
});

test("a total that says more than prep + cook (an overnight rest) is kept", () => {
  const r = recipe({ prep_time_minutes: 20, cook_time_minutes: 240, total_time_minutes: 1440 });
  expect(edit(r, () => ({ prepTime: "25" }))).toEqual({ prep_time_minutes: 25 });
});

test("0 minutes stays 0, and an emptied field is null", () => {
  const r = recipe({ prep_time_minutes: 10, cook_time_minutes: 20, total_time_minutes: 30 });
  expect(edit(r, () => ({ cookTime: "0" }))).toEqual({ cook_time_minutes: 0, total_time_minutes: 10 });
  expect(edit(r, () => ({ cookTime: "" }))).toEqual({ cook_time_minutes: null, total_time_minutes: 10 });
  expect(minutes("0")).toBe(0);
  expect(minutes("")).toBeNull();
});

test("an edited title or description is trimmed; only that field is written", () => {
  const r = recipe();
  expect(edit(r, () => ({ title: "Oats  " }))).toEqual({ title: "Oats" });
  expect(edit(r, () => ({ description: "  " }))).toEqual({ description: null });
});
