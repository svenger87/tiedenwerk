/**
 * Cooking mode's memory, per device: which steps and ingredients are ticked,
 * for which number of servings, and whether the cooking view was open.
 *
 * Ticks used to live in component state, so leaving the page, turning the
 * tablet or a reload (2 ticked → 0) lost them halfway through a recipe. They
 * now stay on this device until "Fertig" — not in the database: the kitchen
 * tablet's half-made Bolognese is nobody else's business, and two people
 * cooking the same recipe on two screens should not untick each other.
 */

export interface CookingState {
  v: 1;
  /** The cooking view is open (a reload comes back to it). */
  open: boolean;
  steps: number[];
  /** Ingredient row ids. "Hab ich" while cooking — not "kaufen". */
  ingredients: string[];
  servings: number | null;
  startedAt: number;
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

const key = (recipeId: string) => `tiedenwerk.cooking.${recipeId}`;

export function emptyCooking(now = Date.now()): CookingState {
  return { v: 1, open: true, steps: [], ingredients: [], servings: null, startedAt: now };
}

const numbers = (value: unknown) => (Array.isArray(value) ? value.filter((n): n is number => typeof n === "number") : []);
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((s): s is string => typeof s === "string") : []);

export function readCooking(storage: Storage | null | undefined, recipeId: string): CookingState | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key(recipeId));
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<CookingState>;
    if (!data || data.v !== 1) return null;
    return {
      v: 1,
      open: data.open === true,
      steps: numbers(data.steps),
      ingredients: strings(data.ingredients),
      servings: typeof data.servings === "number" && data.servings > 0 ? data.servings : null,
      startedAt: typeof data.startedAt === "number" ? data.startedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function writeCooking(storage: Storage | null | undefined, recipeId: string, state: CookingState | null): void {
  if (!storage) return;
  try {
    if (state) storage.setItem(key(recipeId), JSON.stringify(state));
    else storage.removeItem(key(recipeId));
  } catch {
    // Private mode or a full disk: cooking still works, it just won't be remembered.
  }
}

export function toggleIn<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/** Anything worth coming back to: a tick, or the view left open. */
export function hasProgress(state: CookingState | null): boolean {
  return !!state && (state.steps.length > 0 || state.ingredients.length > 0);
}
