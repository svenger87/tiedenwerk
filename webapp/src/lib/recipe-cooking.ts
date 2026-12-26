/**
 * Cooking mode's memory, per device: which steps and ingredients are ticked,
 * for which number of servings, and whether the cooking view was open.
 *
 * Ticks used to live in component state, so leaving the page, turning the
 * tablet or a reload (2 ticked → 0) lost them halfway through a recipe. They
 * now stay on this device until "Fertig", or until nothing was changed for
 * COOKING_KEPT_MS — not in the database: the kitchen tablet's half-made
 * Bolognese is nobody else's business, and two people cooking the same recipe
 * on two screens should not untick each other.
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
  /** The last change; absent in what was stored before it was kept. */
  changedAt?: number;
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

const key = (recipeId: string) => `tiedenwerk.cooking.${recipeId}`;

export function emptyCooking(now = Date.now()): CookingState {
  return { v: 1, open: true, steps: [], ingredients: [], servings: null, startedAt: now };
}

/**
 * How long untouched progress is kept: dough started in the evening is still
 * there late the next morning, and last week's half-ticked Bolognese is not.
 */
export const COOKING_KEPT_MS = 16 * 60 * 60 * 1000;

export function cookingExpired(state: CookingState, now = Date.now()): boolean {
  return now - (state.changedAt ?? state.startedAt) > COOKING_KEPT_MS;
}

/**
 * Cooking started from a planned meal: today's progress is picked up again,
 * for the number of servings the meal was planned with.
 */
export function cookPlannedMeal(ongoing: CookingState | null, plannedServings: number | null, now = Date.now()): CookingState {
  const state = ongoing ?? emptyCooking(now);
  return { ...state, open: true, servings: plannedServings ?? state.servings };
}

const numbers = (value: unknown) => (Array.isArray(value) ? value.filter((n): n is number => typeof n === "number") : []);
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((s): s is string => typeof s === "string") : []);

export function readCooking(storage: Storage | null | undefined, recipeId: string, now = Date.now()): CookingState | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key(recipeId));
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<CookingState>;
    if (!data || data.v !== 1) return null;
    const state: CookingState = {
      v: 1,
      open: data.open === true,
      steps: numbers(data.steps),
      ingredients: strings(data.ingredients),
      servings: typeof data.servings === "number" && data.servings > 0 ? data.servings : null,
      startedAt: typeof data.startedAt === "number" ? data.startedAt : now,
      ...(typeof data.changedAt === "number" ? { changedAt: data.changedAt } : {}),
    };
    return cookingExpired(state, now) ? null : state;
  } catch {
    return null;
  }
}

export function writeCooking(storage: Storage | null | undefined, recipeId: string, state: CookingState | null, now = Date.now()): void {
  if (!storage) return;
  try {
    if (state) storage.setItem(key(recipeId), JSON.stringify({ ...state, changedAt: now }));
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
