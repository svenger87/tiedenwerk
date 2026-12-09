/**
 * The recipe form's values and what a save has to write, without React, so
 * the "an unchanged save writes nothing" rule can be tested.
 *
 * A save compares the form as it is now with the form as it was filled from
 * the stored recipe, field by field, and sends only the fields the user
 * changed. Comparing re-read form values with stored values instead turned a
 * stored 0 minutes into "" and back into NULL, trimmed an untouched
 * description, and rewrote the total time on every save.
 */
import { parseInstructions } from "@/lib/recipe-instructions";
import { linesFromRows, planIngredientSave, type EditorLine, type IngredientSavePlan } from "@/lib/recipe-ingredient-line";
import type { RecipeInstruction, RecipeWithIngredients } from "@/types/database";

export type Difficulty = "einfach" | "mittel" | "schwer";

/** What the form holds. Strings for the number fields: empty means "not given". */
export interface RecipeFormValues {
  title: string;
  description: string;
  imageUrl: string | null;
  servings: string;
  prepTime: string;
  cookTime: string;
  difficulty: Difficulty | null;
  tags: string[];
  ingredients: (EditorLine & { key: string })[];
  /** A step keeps its picture: the old form saved text only, and the pictures were gone. */
  steps: { key: string; text: string; image_url?: string }[];
}

let keySeq = 0;
export const newKey = () => `k${++keySeq}`;

export function emptyRecipeForm(): RecipeFormValues {
  return {
    title: "",
    description: "",
    imageUrl: null,
    servings: "",
    prepTime: "",
    cookTime: "",
    difficulty: null,
    tags: [],
    ingredients: [{ key: newKey(), line: "", group: null }],
    steps: [{ key: newKey(), text: "" }],
  };
}

/** Servings: a whole positive number, or null for empty or nonsense. */
export function wholeNumber(value: string): number | null {
  const n = parseInt(value.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Minutes: a whole number from 0 up ("no cooking" is 0, and an import writes it), or null for empty. */
export function minutes(value: string): number | null {
  if (!/^\s*\d+\s*$/.test(value)) return null;
  return parseInt(value.trim(), 10);
}

export function stepsFromForm(steps: RecipeFormValues["steps"]): RecipeInstruction[] {
  return steps
    .map((s) => ({ text: s.text.trim(), image_url: s.image_url }))
    .filter((s) => s.text)
    .map((s, i) => (s.image_url ? { step: i + 1, text: s.text, image_url: s.image_url } : { step: i + 1, text: s.text }));
}

const numberField = (value: number | null | undefined) => (value === null || value === undefined ? "" : String(value));

export function formFromRecipe(recipe: RecipeWithIngredients, locale: string | undefined): RecipeFormValues {
  const lines = linesFromRows(recipe.ingredients ?? [], locale).map((l) => ({ ...l, key: newKey() }));
  const steps = parseInstructions(recipe.instructions).map((s) => ({ key: newKey(), text: s.text, image_url: s.image_url }));
  return {
    title: recipe.title ?? "",
    description: recipe.description ?? "",
    imageUrl: recipe.image_url ?? null,
    // Empty stays empty: the old form made "no servings" 4 and "no difficulty" Mittel.
    servings: recipe.servings ? String(recipe.servings) : "",
    // 0 minutes is a value ("no cooking"), not "not given".
    prepTime: numberField(recipe.prep_time_minutes),
    cookTime: numberField(recipe.cook_time_minutes),
    difficulty: (recipe.difficulty as Difficulty | null) ?? null,
    tags: (recipe.tags ?? []).map((tag) => tag.name),
    ingredients: lines.length > 0 ? lines : [{ key: newKey(), line: "", group: null }],
    steps: steps.length > 0 ? steps : [{ key: newKey(), text: "" }],
  };
}

export interface RecipeEditPatch {
  title?: string;
  description?: string | null;
  image_url?: string | null;
  servings?: number | null;
  prep_time_minutes?: number | null;
  cook_time_minutes?: number | null;
  total_time_minutes?: number | null;
  difficulty?: Difficulty | null;
  instructions?: RecipeInstruction[];
  ingredientPlan?: IngredientSavePlan;
  tags?: string[];
}

/**
 * What a save has to send: only the fields the user changed since the form
 * was filled (`before`). A save that changes nothing sends nothing, so the
 * row (and its updated_at) stays exactly as it was.
 *
 * The total time has no field of its own. It follows prep and cook only when
 * it was their sum; a total that says more (an overnight rest) is kept.
 */
export function recipeChanges(
  recipe: RecipeWithIngredients,
  before: RecipeFormValues,
  now: RecipeFormValues,
  locale: string | undefined,
): RecipeEditPatch {
  const out: RecipeEditPatch = {};
  if (now.title !== before.title) out.title = now.title.trim();
  if (now.description !== before.description) out.description = now.description.trim() || null;
  if ((now.imageUrl || null) !== (before.imageUrl || null)) out.image_url = now.imageUrl || null;
  if (now.servings !== before.servings) out.servings = wholeNumber(now.servings);

  const prepChanged = now.prepTime !== before.prepTime;
  const cookChanged = now.cookTime !== before.cookTime;
  if (prepChanged) out.prep_time_minutes = minutes(now.prepTime);
  if (cookChanged) out.cook_time_minutes = minutes(now.cookTime);
  if (prepChanged || cookChanged) {
    const storedSum = (recipe.prep_time_minutes ?? 0) + (recipe.cook_time_minutes ?? 0);
    if ((recipe.total_time_minutes ?? 0) === storedSum) {
      const prep = minutes(now.prepTime);
      const cook = minutes(now.cookTime);
      const total = prep === null && cook === null ? null : (prep ?? 0) + (cook ?? 0);
      if (total !== (recipe.total_time_minutes ?? null)) out.total_time_minutes = total;
    }
  }

  if (now.difficulty !== before.difficulty) out.difficulty = now.difficulty;

  const stepsNow = stepsFromForm(now.steps);
  if (JSON.stringify(stepsNow) !== JSON.stringify(stepsFromForm(before.steps))) out.instructions = stepsNow;

  const plan = planIngredientSave(recipe.ingredients ?? [], now.ingredients, locale);
  if (!plan.unchanged) out.ingredientPlan = plan;

  if ([...now.tags].sort().join("\u0000") !== [...before.tags].sort().join("\u0000")) out.tags = now.tags;
  return out;
}
