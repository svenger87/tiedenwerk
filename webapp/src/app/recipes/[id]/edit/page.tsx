"use client";

import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ChefHat, ArrowLeft } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipProvider } from "@/components/ui/tooltip";
import { toast } from "sonner";
import { PageHeader } from "@/components/page-header";
import { useRecipe, useUpdateRecipe, useKeyboardShortcuts, useSwipeNavigation, type UpdateRecipeInput } from "@/hooks";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { parseInstructions } from "@/lib/recipe-instructions";
import { linesFromRows, planIngredientSave } from "@/lib/recipe-ingredient-line";
import {
  RecipeForm,
  newKey,
  stepsFromForm,
  wholeNumber,
  type Difficulty,
  type RecipeFormValues,
} from "@/components/recipes/recipe-form";
import type { RecipeWithIngredients } from "@/types/database";

function formFromRecipe(recipe: RecipeWithIngredients, locale: string | undefined): RecipeFormValues {
  const lines = linesFromRows(recipe.ingredients ?? [], locale).map((l) => ({ ...l, key: newKey() }));
  const steps = parseInstructions(recipe.instructions).map((s) => ({ key: newKey(), text: s.text, image_url: s.image_url }));
  return {
    title: recipe.title ?? "",
    description: recipe.description ?? "",
    imageUrl: recipe.image_url ?? null,
    // Empty stays empty: the old form made "no servings" 4 and "no difficulty" Mittel.
    servings: recipe.servings ? String(recipe.servings) : "",
    prepTime: recipe.prep_time_minutes ? String(recipe.prep_time_minutes) : "",
    cookTime: recipe.cook_time_minutes ? String(recipe.cook_time_minutes) : "",
    difficulty: (recipe.difficulty as Difficulty | null) ?? null,
    tags: (recipe.tags ?? []).map((tag) => tag.name),
    ingredients: lines.length > 0 ? lines : [{ key: newKey(), line: "", group: null }],
    steps: steps.length > 0 ? steps : [{ key: newKey(), text: "" }],
  };
}

/**
 * What a save has to send: only what differs from the recipe as loaded. A
 * save that changes nothing sends nothing, so the row (and its updated_at)
 * stays exactly as it was.
 */
function changes(recipe: RecipeWithIngredients, before: RecipeFormValues, now: RecipeFormValues, locale: string | undefined) {
  const out: Omit<UpdateRecipeInput, "id"> = {};
  const title = now.title.trim();
  if (title !== (recipe.title ?? "")) out.title = title;
  const description = now.description.trim() || null;
  if (description !== (recipe.description ?? null)) out.description = description;
  if ((now.imageUrl || null) !== (recipe.image_url ?? null)) out.image_url = now.imageUrl || null;
  const servings = wholeNumber(now.servings);
  if (servings !== (recipe.servings ?? null)) out.servings = servings;
  const prep = wholeNumber(now.prepTime);
  const cook = wholeNumber(now.cookTime);
  if (prep !== (recipe.prep_time_minutes ?? null) || cook !== (recipe.cook_time_minutes ?? null)) {
    out.prep_time_minutes = prep;
    out.cook_time_minutes = cook;
    out.total_time_minutes = (prep ?? 0) + (cook ?? 0) || null;
  }
  if (now.difficulty !== ((recipe.difficulty as Difficulty | null) ?? null)) out.difficulty = now.difficulty;

  const stepsNow = stepsFromForm(now.steps);
  if (JSON.stringify(stepsNow) !== JSON.stringify(stepsFromForm(before.steps))) out.instructions = stepsNow;

  const plan = planIngredientSave(recipe.ingredients ?? [], now.ingredients, locale);
  if (!plan.unchanged) out.ingredientPlan = plan;

  const tagsBefore = [...before.tags].sort().join("\u0000");
  if ([...now.tags].sort().join("\u0000") !== tagsBefore) out.tags = now.tags;
  return out;
}

export default function EditRecipePage() {
  useKeyboardShortcuts();
  useSwipeNavigation();
  const t = useTranslations("recipes");
  const tCommon = useTranslations("common");
  const params = useParams();
  const router = useRouter();
  const recipeId = params.id as string;
  const locale = useIntlLocale();

  const { data: recipe, isLoading, error } = useRecipe(recipeId);
  const updateRecipe = useUpdateRecipe();

  // Filled once per recipe, during render: a refetch (a window focus) leaves
  // what is being typed alone, and another recipe's edit page fills the form
  // with that one.
  const [loaded, setLoaded] = useState<{ id: string; values: RecipeFormValues } | null>(null);
  const [values, setValues] = useState<RecipeFormValues | null>(null);
  if (recipe && recipe.id !== loaded?.id) {
    const initial = formFromRecipe(recipe, locale);
    setLoaded({ id: recipe.id, values: initial });
    setValues(initial);
  }

  const handleSave = async () => {
    if (!recipe || !values || !loaded || !values.title.trim()) return;
    const patch = changes(recipe, loaded.values, values, locale);
    if (Object.keys(patch).length === 0) {
      router.push(`/recipes/${recipeId}`);
      return;
    }
    try {
      await updateRecipe.mutateAsync({ id: recipeId, ...patch });
      toast.success(t("edit.saved"));
      router.push(`/recipes/${recipeId}`);
    } catch {
      toast.error(t("edit.updateFailed"));
    }
  };

  if (isLoading) {
    return (
      <TooltipProvider>
        <main id="main-content" className="min-h-page relative overflow-hidden">
          <div className="page-gradient" />
          <div className="relative z-10 p-4 md:p-8 max-w-3xl mx-auto safe-area-inset">
            <Skeleton className="h-10 w-48 mb-6" />
            <Card className="p-6">
              <Skeleton className="h-6 w-32 mb-4" />
              <div className="flex flex-col gap-4">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-20 w-full" />
              </div>
            </Card>
          </div>
        </main>
      </TooltipProvider>
    );
  }

  if (error || !recipe || !values) {
    return (
      <TooltipProvider>
        <main id="main-content" className="min-h-page relative overflow-hidden">
          <div className="page-gradient" />
          <div className="relative z-10 p-4 md:p-8 max-w-3xl mx-auto safe-area-inset">
            <Card className="p-8 text-center">
              <ChefHat className="size-12 mx-auto mb-3 text-destructive opacity-50" />
              <p className="text-destructive font-medium">{t("detail.notFoundTitle")}</p>
              <p className="text-sm text-muted-foreground mt-1 mb-4">{t("detail.notFoundDescription")}</p>
              <Button asChild variant="outline">
                <Link href="/recipes">
                  <ArrowLeft className="size-4" />
                  {t("detail.backToRecipes")}
                </Link>
              </Button>
            </Card>
          </div>
        </main>
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider>
      <main id="main-content" className="min-h-page relative overflow-hidden">
        <div className="page-gradient" />
        <div className="relative z-10 p-4 md:p-8 max-w-3xl mx-auto safe-area-inset">
          <PageHeader
            icon={ChefHat}
            title={t("edit.title")}
            subtitle={recipe.title}
            backHref={`/recipes/${recipeId}`}
            backLabel={recipe.title}
            className="mb-6"
          />
          <RecipeForm
            values={values}
            onChange={setValues}
            onSubmit={handleSave}
            submitting={updateRecipe.isPending}
            submitLabel={tCommon("save")}
            cancel={
              <Button asChild variant="outline">
                <Link href={`/recipes/${recipeId}`}>{tCommon("cancel")}</Link>
              </Button>
            }
          />
        </div>
      </main>
    </TooltipProvider>
  );
}
