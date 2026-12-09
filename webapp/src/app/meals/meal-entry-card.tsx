"use client";

import { useTranslations } from "next-intl";
import { ArrowRight, ChefHat, Clock, GripVertical, MoreVertical, ShoppingCart, Trash2, Users } from "lucide-react";
import { useDraggable } from "@dnd-kit/core";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatRecipeTime } from "@/lib/recipe-time";
import { mealName, mealNote, mealPeople, peopleLabel } from "@/lib/meal-plan";
import type { MealPlanEntryWithRecipe, Person } from "@/types/database";
import { pressable } from "@/lib/pressable";

export type MealCardAction = "open" | "postpone" | "shopping" | "delete";

/**
 * A planned meal on the week. A tap opens its sheet, everywhere. The ⋮ menu
 * is there only where a mouse can hover: on the wall and a tablet it was
 * always visible and sat on the dish's name ("Pfannkuche", "Linsensupp").
 * The grip on the left edge drags it.
 */
export function MealEntryCard({
  entry,
  people,
  onAction,
  isDragging = false,
  overlay = false,
}: {
  entry: MealPlanEntryWithRecipe;
  people: Person[];
  onAction: (action: MealCardAction) => void;
  isDragging?: boolean;
  /** The copy that follows the pointer while dragging. */
  overlay?: boolean;
}) {
  const t = useTranslations("meals");
  // formatRecipeTime's keys live in the "recipes" namespace.
  const tRecipes = useTranslations("recipes");

  // A draggable, not a sortable: a card is not a drop target, so a meal
  // dropped onto another lands in that meal's slot (lib/meal-plan.ts dropSlot).
  const { attributes, listeners, setNodeRef } = useDraggable({ id: entry.id, disabled: overlay });

  const name = mealName(entry) ?? t("unnamedMeal");
  const note = mealNote(entry);
  const forWhom = mealPeople(entry.attendees, people);
  const time = entry.recipe ? formatRecipeTime(tRecipes, entry.recipe.total_time_minutes) : null;
  const isNameOnly = !entry.recipe;

  return (
    <div ref={setNodeRef} className={`group relative min-w-0 ${isDragging ? "opacity-50" : ""}`} data-meal-card={entry.id}>
      <Card className="cursor-pointer transition-all hover:ring-1 hover:ring-primary/50">
        <CardContent className="p-2 wall-portrait:p-2.5">
          <div className="relative">
            <div
              {...attributes}
              {...listeners}
              // On the card's left edge, the whole height of it, in the
              // card's padding: the dish name keeps its width. touch-none: a
              // finger's move would otherwise scroll the page and cancel the
              // drag. Hover-revealed where a mouse hovers.
              className="absolute -left-3 top-0 bottom-0 z-10 flex w-3 touch-none items-center justify-center text-muted-foreground/50 hover:text-muted-foreground cursor-grab opacity-60 transition-opacity can-hover:opacity-0 can-hover:group-hover:opacity-100 can-hover:group-focus-within:opacity-100 wall-portrait:-left-4 wall-portrait:w-4"
              aria-label={t("dragAria", { name })}
            >
              <GripVertical className="size-3 wall-portrait:size-4" />
            </div>

            {/* The press target is the whole card: its ::before reaches over
                the card's padding, and min-h-7 makes a one-line card a 44px
                target. The grip and the menu sit above it (z-10). */}
            <div
              className="min-h-7 min-w-0 before:absolute before:-inset-2 before:content-[''] wall-portrait:before:-inset-2.5"
              {...pressable(() => onAction("open"))}
              data-meal-open
            >
              <p
                className={`leading-tight line-clamp-2 break-words hyphens-auto wall-portrait:line-clamp-4 wall-portrait:text-lg ${
                  isNameOnly ? "text-sm font-medium italic text-foreground/80 wall-portrait:text-lg" : "text-base font-medium"
                }`}
              >
                {name}
              </p>
              {note && <p className="mt-0.5 text-xs text-muted-foreground line-clamp-1 wall-portrait:text-sm">{note}</p>}
              {(time || (entry.recipe && entry.servings) || forWhom.length > 0) && (
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground wall-portrait:text-base">
                  {forWhom.length > 0 && (
                    <span className="flex min-w-0 items-center gap-1 wall-portrait:basis-full wall-portrait:flex-wrap" data-meal-people>
                      <span className="flex shrink-0 -space-x-0.5" aria-hidden="true">
                        {forWhom.map((p) => (
                          <span key={p.id} className="size-2.5 rounded-full ring-1 ring-card wall-portrait:size-3.5" style={{ backgroundColor: p.color }} />
                        ))}
                      </span>
                      {/* The names where there is room to read them: the list on
                          a phone and the wall. The grid's cells keep the dots. */}
                      <span className="sr-only font-medium text-foreground/80 [[data-meal-view=list]_&]:not-sr-only wall-portrait:not-sr-only">
                        <span className="sr-only">{t("forPeople", { names: "" }).trim()} </span>
                        {peopleLabel(forWhom)}
                      </span>
                    </span>
                  )}
                  {time && (
                    <span className="flex items-center gap-0.5">
                      <Clock className="size-3 shrink-0 wall-portrait:size-4" aria-hidden="true" />
                      {time}
                    </span>
                  )}
                  {entry.recipe && entry.servings && (
                    <span className="flex items-center gap-0.5" aria-label={tRecipes("servingsCount", { count: entry.servings })}>
                      <Users className="size-3 shrink-0 wall-portrait:size-4" aria-hidden="true" />
                      {entry.servings}
                    </span>
                  )}
                </div>
              )}

            </div>

            {!overlay && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="absolute -right-1 -top-1 z-10 hidden size-7 bg-card transition-opacity can-hover:opacity-0 can-hover:inline-flex can-hover:group-hover:opacity-100 can-hover:group-focus-within:opacity-100 focus-visible:opacity-100"
                    aria-label={t("entryOptionsAria")}
                  >
                    <MoreVertical className="size-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => onAction("open")}>
                    <ChefHat className="size-4 mr-2" />
                    {t("menuOpen")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onAction("postpone")}>
                    <ArrowRight className="size-4 mr-2" />
                    {t("menuPostpone")}
                  </DropdownMenuItem>
                  {entry.recipe && (
                    <DropdownMenuItem onClick={() => onAction("shopping")}>
                      <ShoppingCart className="size-4 mr-2" />
                      {tRecipes("detail.toListButton")}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => onAction("delete")} className="text-destructive">
                    <Trash2 className="size-4 mr-2" />
                    {t("menuDelete")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
