"use client";

import { TYPE } from "@/components/type-scale";
import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import {
  DndContext,
  DragOverlay,
  type useSensors,
  type DragStartEvent,
  type DragEndEvent,
} from "@dnd-kit/core";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { useMealPlan } from "@/hooks";
import { MEAL_ORDER, suggestedMealType } from "@/lib/meal-plan";
import type { MealPlanEntryWithRecipe, MealType, Person } from "@/types/database";
import { mealCollision } from "./use-meal-drag";
import { MEAL_TYPE_ICONS } from "./meal-options";
import { ListMealGroup } from "./meal-slot";
import { MealEntryCard, type MealCardAction } from "./meal-entry-card";

/**
 * The week as a list of days, the phone's default; drag a meal to move it.
 * It opens at today: on a Wednesday today was two screens below Monday.
 */
export function MealWeekList({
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
  isDragActive,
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
  isDragActive: boolean;
}) {
  const t = useTranslations("meals");
  const todayRef = useRef<HTMLDivElement | null>(null);
  const scrolledFor = useRef<string | null>(null);
  const hasToday = weekDates.includes(today);

  // Once per week shown, when it holds today and is drawn; not on every
  // refetch, which would yank the list back while someone scrolls it.
  useEffect(() => {
    if (!hasToday || !mealPlanData || scrolledFor.current === weekDates[0]) return;
    scrolledFor.current = weekDates[0];
    if (weekDates[0] === today) return;
    todayRef.current?.scrollIntoView({ block: "start", behavior: "auto" });
  }, [hasToday, mealPlanData, weekDates, today]);

  return (
    <DndContext sensors={sensors} collisionDetection={mealCollision} onDragStart={handleDragStart} onDragEnd={handleDragEnd} onDragCancel={handleDragCancel}>
      <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3" data-meal-view="list">
        {weekDates.map((date) => {
          const dayEntries = mealPlanData?.entries.filter((e) => e.date === date) || [];
          const d = new Date(date + "T12:00:00");
          const isToday = date === today;
          const hasMeals = dayEntries.length > 0;

          return (
            <Card
              key={date}
              ref={isToday ? todayRef : undefined}
              className={`scroll-mt-[calc(var(--safe-top,0px)+1rem)] ${isToday ? "ring-2 ring-primary/60" : ""}`}
            >
              <CardContent className="p-3">
                <div className="mb-3 flex items-center justify-between border-b border-border/60 pb-2">
                  <h3 className={TYPE.section} aria-current={isToday ? "date" : undefined}>
                    {d.toLocaleDateString(intlLocale, { weekday: "short", day: "numeric", month: "short" })}
                    {isToday && (
                      <Badge variant="secondary" className="ml-2 bg-primary align-middle font-sans text-primary-foreground">
                        {t("todayBadge")}
                      </Badge>
                    )}
                  </h3>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-11 -my-1 rounded-full bg-primary/10 text-primary"
                    onClick={() => handleAddClick(date, suggestedMealType(dayEntries))}
                    aria-label={t("addToDayAria", { day: d.toLocaleDateString(intlLocale, { weekday: "long", day: "numeric", month: "long" }) })}
                  >
                    <Plus className="size-5" />
                  </Button>
                </div>

                {hasMeals || isDragActive ? (
                  <div className="flex flex-col gap-1.5">
                    {MEAL_ORDER.map((mealType) => {
                      const typeEntries = dayEntries.filter((e) => e.meal_type === mealType);
                      // Empty rows appear only while dragging: they exist to
                      // be dropped onto, and four near-blank rows per day the
                      // rest of the time would bury the meals that are planned.
                      if (typeEntries.length === 0 && !isDragActive) return null;

                      return (
                        <ListMealGroup
                          key={mealType}
                          date={date}
                          mealType={mealType}
                          label={mealTypeLabel(mealType)}
                          icon={MEAL_TYPE_ICONS[mealType]}
                          isEmpty={typeEntries.length === 0}
                        >
                          <div className="flex flex-col gap-1.5">
                            {typeEntries.map((entry) => (
                              <MealEntryCard
                                key={entry.id}
                                entry={entry}
                                people={people}
                                onAction={(action) => handleEntryAction(action, entry)}
                              />
                            ))}
                          </div>
                        </ListMealGroup>
                      );
                    })}
                  </div>
                ) : (
                  <p className={`py-1 ${TYPE.meta}`}>{t("listEmpty")}</p>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      <DragOverlay>
        {activeEntry && <MealEntryCard entry={activeEntry} people={people} onAction={() => {}} isDragging overlay />}
      </DragOverlay>
    </DndContext>
  );
}
