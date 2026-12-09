"use client";

import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { useDroppable } from "@dnd-kit/core";
import type { MealPlanEntryWithRecipe, MealType, Person } from "@/types/database";
import { MEAL_TYPE_ICONS, pickMealHint } from "./meal-options";
import { MealEntryCard, type MealCardAction } from "./meal-entry-card";

/**
 * A meal-type row in list view, as a drop target.
 *
 * Same drop-target id contract as MealSlot (`date_mealType`) so one handler
 * serves both views.
 */
export function ListMealGroup({
  date,
  mealType,
  label,
  icon: TypeIcon,
  children,
  isEmpty,
}: {
  date: string;
  mealType: MealType;
  label: string;
  icon: (typeof MEAL_TYPE_ICONS)[MealType];
  children?: React.ReactNode;
  isEmpty?: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `${date}_${mealType}` });

  return (
    <div
      ref={setNodeRef}
      className={`rounded-lg transition-colors ${
        isOver
          ? "bg-primary/15 ring-1 ring-primary"
          : isEmpty
          ? "border border-dashed border-border/40"
          : ""
      } ${isEmpty ? "px-2 py-1.5" : ""}`}
    >
      <p className="text-kiosk-label mb-1 flex items-center gap-1">
        <TypeIcon className="size-3.5" />
        {label}
      </p>
      {children}
    </div>
  );
}

/** One cell of the week grid: a day's breakfast, lunch, dinner or snack. */
export function MealSlot({
  date,
  mealType,
  entries,
  people,
  isToday,
  thin = false,
  onAddClick,
  onEntryAction,
}: {
  date: string;
  mealType: MealType;
  entries: MealPlanEntryWithRecipe[];
  people: Person[];
  isToday: boolean;
  /** The snack row in a week without snacks: a thin strip with a "+". */
  thin?: boolean;
  onAddClick: () => void;
  onEntryAction: (action: MealCardAction, entry: MealPlanEntryWithRecipe) => void;
}) {
  const t = useTranslations("meals");
  const tHints = useTranslations("mealHints");
  const slotEntries = entries.filter((e) => e.date === date && e.meal_type === mealType);

  // Make this slot a drop target with ID format: date_mealType
  const { setNodeRef, isOver } = useDroppable({ id: `${date}_${mealType}` });

  const MealIcon = MEAL_TYPE_ICONS[mealType];
  // Seeded hint from the locale-aware mealHints namespace
  const hint = thin ? "" : pickMealHint(tHints(mealType), mealType, date);

  return (
    <div
      ref={setNodeRef}
      data-today={isToday ? "" : undefined}
      className={`${thin ? "min-h-11" : "min-h-[90px]"} min-w-0 p-2 rounded-lg border transition-colors wall-portrait:p-2.5 ${
        isOver
          ? "bg-primary/15 border-primary border-solid"
          : slotEntries.length === 0
          ? `border-dashed border-border/40 hover:border-primary/40 hover:bg-accent/40 ${isToday ? "bg-primary/5" : ""}`
          : `border-solid ${isToday ? "border-primary/40 bg-primary/10" : "border-border bg-muted/30"}`
      }`}
    >
      {slotEntries.length === 0 ? (
        <button
          onClick={onAddClick}
          aria-label={hint ? t("addHintAria", { hint }) : t("addMealTypeAria", { meal: t(`mealType.${mealType}` as "mealType.snack") })}
          className={`size-full ${thin ? "min-h-7" : "min-h-[60px]"} flex flex-col items-center justify-center gap-1.5 text-muted-foreground/50 hover:text-muted-foreground hover:bg-primary/5 active:bg-primary/10 transition-all duration-200 group rounded-md`}
        >
          <div className="flex items-center gap-1.5">
            {!thin && <MealIcon className="size-3.5 wall-portrait:size-5" />}
            <Plus className="size-3.5 text-primary/60 group-hover:text-primary wall-portrait:size-5" />
          </div>
          {hint && <span className="text-2xs wall-portrait:text-sm">{hint}?</span>}
        </button>
      ) : (
        <div className="flex flex-col gap-2">
          {slotEntries.map((entry) => (
            <MealEntryCard
              key={entry.id}
              entry={entry}
              people={people}
              onAction={(action) => onEntryAction(action, entry)}
            />
          ))}
          <button
            onClick={onAddClick}
            aria-label={t("addAnotherAria")}
            className="w-full min-h-8 py-1 text-xs text-muted-foreground/50 hover:text-muted-foreground transition-colors flex items-center justify-center gap-1 wall-portrait:min-h-11 wall-portrait:text-base"
          >
            <Plus className="size-3 wall-portrait:size-4" />
            {t("addInline")}
          </button>
        </div>
      )}
    </div>
  );
}
