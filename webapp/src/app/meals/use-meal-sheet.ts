import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useAddMealPlanEntry, useUpdateMealPlanEntry } from "@/hooks";
import { normaliseAttendees, servingsFor } from "@/lib/meal-plan";
import type { MealPlanEntryWithRecipe, MealType, Person, Recipe } from "@/types/database";
import type { MealActions } from "./use-meal-actions";

/** What the sheet is editing: a new meal, or one already planned. */
export interface MealDraft {
  entry: MealPlanEntryWithRecipe | null;
  date: string;
  mealType: MealType;
  /** The recipe chosen, or null for a meal with just a name. */
  recipe: Pick<Recipe, "id" | "title" | "image_url" | "total_time_minutes" | "servings"> | null;
  /** A meal without a recipe: its name (stored in `note`). */
  name: string;
  /** A recipe meal's note. */
  note: string;
  servings: number | null;
  /** Set by a tap on − or +: from then on "für wen" no longer sets the servings. */
  servingsTouched: boolean;
  /** null is everyone. */
  attendees: string[] | null;
  /** The recipe list is open (always for a new meal without a recipe). */
  picking: boolean;
}

/**
 * The meal sheet's state: one sheet for planning a meal and for a planned
 * one, replacing the add dialog, the recipe detail, the ingredient picker,
 * "Notiz bearbeiten" and "Umplanen".
 */
export function useMealSheet({ people, weekOf, actions }: { people: Person[]; weekOf: (date: string) => string; actions: MealActions }) {
  const t = useTranslations("meals");
  const [draft, setDraft] = useState<MealDraft | null>(null);
  const addEntry = useAddMealPlanEntry();
  const updateEntry = useUpdateMealPlanEntry();
  const everyone = people.map((p) => p.id);

  const openNew = (date: string, mealType: MealType, recipe: MealDraft["recipe"] = null) =>
    setDraft({
      entry: null,
      date,
      mealType,
      recipe,
      name: "",
      note: "",
      servings: servingsFor(null, people.length),
      servingsTouched: false,
      attendees: null,
      picking: !recipe,
    });

  const openEntry = (entry: MealPlanEntryWithRecipe) =>
    setDraft({
      entry,
      date: entry.date,
      mealType: entry.meal_type as MealType,
      recipe: entry.recipe,
      name: entry.recipe ? "" : entry.note ?? "",
      note: entry.recipe ? entry.note ?? "" : "",
      servings: entry.servings ?? entry.recipe?.servings ?? null,
      servingsTouched: true,
      attendees: entry.attendees && entry.attendees.length > 0 ? normaliseAttendees(entry.attendees, everyone) : null,
      picking: false,
    });

  const close = () => setDraft(null);
  const update = (patch: Partial<MealDraft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  const setAttendees = (attendees: string[] | null) =>
    setDraft((d) => {
      if (!d) return d;
      const next = attendees ? normaliseAttendees(attendees, everyone) : null;
      return { ...d, attendees: next, servings: d.servingsTouched ? d.servings : servingsFor(next, people.length) };
    });

  const setServings = (servings: number) => update({ servings: Math.max(1, Math.min(99, servings)), servingsTouched: true });

  const pending = addEntry.isPending || updateEntry.isPending;

  /** Plan a new meal: with this recipe, or with just the name typed. */
  const plan = async (recipe: MealDraft["recipe"]) => {
    if (!draft || draft.entry || pending) return;
    const name = draft.name.trim();
    if (!recipe && !name) return;
    try {
      await addEntry.mutateAsync({
        weekStart: weekOf(draft.date),
        entry: {
          date: draft.date,
          meal_type: draft.mealType,
          recipe_id: recipe?.id ?? null,
          note: recipe ? draft.note.trim() || null : name,
          servings: recipe ? draft.servings ?? recipe.servings ?? null : null,
          attendees: draft.attendees,
        },
      });
      close();
    } catch {
      toast.error(t("addFailed"));
    }
  };

  /** Save a planned meal; a new day or meal gets the move's undo. */
  const save = async () => {
    if (!draft?.entry || pending) return;
    const entry = draft.entry;
    const name = draft.name.trim();
    if (!draft.recipe && !name) return;
    const moved = entry.date !== draft.date || entry.meal_type !== draft.mealType;
    try {
      await updateEntry.mutateAsync({
        weekStart: weekOf(entry.date),
        update: {
          id: entry.id,
          ...(moved ? { date: draft.date, meal_type: draft.mealType } : {}),
          recipe_id: draft.recipe?.id ?? null,
          note: draft.recipe ? draft.note.trim() || null : name,
          servings: draft.recipe ? draft.servings : null,
          attendees: draft.attendees,
        },
      });
      close();
      if (moved) actions.announceMove(entry, draft.date, draft.mealType);
    } catch {
      toast.error(t("saveFailed"));
    }
  };

  return { draft, openNew, openEntry, close, update, setAttendees, setServings, plan, save, pending };
}

export type MealSheetState = ReturnType<typeof useMealSheet>;
