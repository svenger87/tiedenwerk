"use client";

import { TYPE } from "@/components/type-scale";
import { Fragment } from "react";
import {
  DndContext,
  DragOverlay,
  type useSensors,
  type DragStartEvent,
  type DragEndEvent,
} from "@dnd-kit/core";
import { Card, CardContent } from "@/components/ui/card";
import { formatDate, type useMealPlan } from "@/hooks";
import { MEAL_ORDER } from "@/lib/meal-plan";
import type { MealPlanEntryWithRecipe, MealType, Person, Recipe } from "@/types/database";
import { mealCollision } from "./use-meal-drag";
import { MEAL_TYPE_ICONS } from "./meal-options";
import { MealSlot } from "./meal-slot";
import { MealEntryCard, type MealCardAction } from "./meal-entry-card";
import { RecipeSuggestions } from "./recipe-suggestions";

/**
 * The week as a grid, meals by type down the side; drag a meal to move it.
 * One grid for the whole week, so on the kitchen's portrait wall the rows
 * stretch to the screen's height (it ended at y≈1000 of 1920), and today's
 * column is tinted the whole way down, not only in its header. A week with
 * no snack draws the snack row as a thin strip.
 */
export function MealWeekGrid({
  sensors,
  handleDragStart,
  handleDragEnd,
  handleDragCancel,
  weekDates,
  today,
  intlLocale,
  mealTypeLabel,
  mealPlanData,
  people,
  handleAddClick,
  handleEntryAction,
  activeEntry,
  recipes,
  onSuggestion,
}: {
  sensors: ReturnType<typeof useSensors>;
  handleDragStart: (event: DragStartEvent) => void;
  handleDragEnd: (event: DragEndEvent) => Promise<void>;
  handleDragCancel: () => void;
  weekDates: string[];
  today: string;
  intlLocale: string;
  mealTypeLabel: (type: MealType) => string;
  mealPlanData: ReturnType<typeof useMealPlan>["data"];
  people: Person[];
  handleAddClick: (date: string, mealType: MealType) => void;
  handleEntryAction: (action: MealCardAction, entry: MealPlanEntryWithRecipe) => void;
  activeEntry: MealPlanEntryWithRecipe | null | undefined;
  recipes: Recipe[];
  onSuggestion: (recipe: Recipe) => void;
}) {
  const entries = mealPlanData?.entries ?? [];
  const noSnacks = !entries.some((e) => e.meal_type === "snack");

  return (
    <>
    <DndContext sensors={sensors} collisionDetection={mealCollision} onDragStart={handleDragStart} onDragEnd={handleDragEnd} onDragCancel={handleDragCancel}>
      <Card><CardContent className="p-4 overflow-x-auto" data-swipe-scroll>
        <div
          className={`grid min-w-[800px] grid-cols-[80px_repeat(7,minmax(0,1fr))] gap-2 ${
            noSnacks ? "wall-portrait:grid-rows-[auto_repeat(3,minmax(0,1fr))_auto]" : "wall-portrait:grid-rows-[auto_repeat(4,minmax(0,1fr))]"
          }`}
          data-meal-view="grid"
        >
          <div />
          {weekDates.map((date) => {
            const isToday = date === today;
            return (
              <div
                key={date}
                className={`text-center p-2 rounded-lg ${isToday ? "bg-primary text-primary-foreground" : ""}`}
                aria-current={isToday ? "date" : undefined}
              >
                <div className={TYPE.axis}>{formatDate(date, intlLocale)}</div>
              </div>
            );
          })}

          {MEAL_ORDER.map((mealType) => {
            const RowIcon = MEAL_TYPE_ICONS[mealType];
            const thin = mealType === "snack" && noSnacks;
            return (
              <Fragment key={mealType}>
                <div className={`flex items-center justify-center gap-1.5 rounded-lg bg-muted/30 p-2 ${thin ? "flex-row" : "flex-col"}`}>
                  <RowIcon className="size-4 text-muted-foreground/60" />
                  <span className={`${TYPE.axis} text-muted-foreground`}>{mealTypeLabel(mealType)}</span>
                </div>
                {weekDates.map((date) => (
                  <MealSlot
                    key={`${date}_${mealType}`}
                    date={date}
                    mealType={mealType}
                    entries={entries}
                    people={people}
                    isToday={date === today}
                    thin={thin}
                    onAddClick={() => handleAddClick(date, mealType)}
                    onEntryAction={handleEntryAction}
                  />
                ))}
              </Fragment>
            );
          })}
        </div>
      </CardContent></Card>

      <DragOverlay>
        {activeEntry && <MealEntryCard entry={activeEntry} people={people} onAction={() => {}} isDragging overlay />}
      </DragOverlay>
    </DndContext>

    {mealPlanData && entries.length === 0 && (
      <div className="mt-4">
        <RecipeSuggestions recipes={recipes} seed={weekDates[0]} onSelect={onSuggestion} />
      </div>
    )}
    </>
  );
}
