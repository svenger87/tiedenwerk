"use client";

import { TYPE } from "@/components/type-scale";
import { getISOWeek } from "date-fns";
import { useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * ‹ "7.–13. Dez." KW 50 › and "Diese Woche": one toolbar row, like the
 * calendar's ‹ Heute ›. It was a card of its own, 80 px tall, whose title
 * broke into five lines next to a wide "Zurück zu aktueller Woche" on a
 * phone.
 */
export function MealWeekHeader({
  weekStart,
  weekRangeDisplay,
  isCurrentWeek,
  goToPrevWeek,
  goToNextWeek,
  goToCurrentWeek,
}: {
  weekStart: string;
  weekRangeDisplay: string;
  isCurrentWeek: boolean;
  goToPrevWeek: () => void;
  goToNextWeek: () => void;
  goToCurrentWeek: () => void;
}) {
  const t = useTranslations("meals");
  const week = getISOWeek(new Date(weekStart + "T12:00:00"));
  return (
    <div className="mb-4 flex items-center gap-2" data-meal-week-toolbar>
      <Button variant="outline" size="icon" className="size-11 shrink-0" onClick={goToPrevWeek} aria-label={t("prevWeekAria")}>
        <ChevronLeft className="size-4" />
      </Button>
      <h2 className="min-w-0 text-center sm:min-w-[11rem]" aria-live="polite">
        <span className={`block whitespace-nowrap ${TYPE.section}`}>{weekRangeDisplay}</span>
        <span className={`block ${TYPE.meta}`}>{t("weekNumber", { number: week })}</span>
      </h2>
      <Button variant="outline" size="icon" className="size-11 shrink-0" onClick={goToNextWeek} aria-label={t("nextWeekAria")}>
        <ChevronRight className="size-4" />
      </Button>
      {!isCurrentWeek && (
        <Button variant="outline" className="h-11 shrink-0 rounded-full px-4" onClick={goToCurrentWeek}>
          {t("thisWeek")}
        </Button>
      )}
    </div>
  );
}
