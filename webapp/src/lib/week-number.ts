import { getWeek } from "date-fns";
import type { WeekStartsOn } from "@/hooks/use-week-start";

/**
 * A week has one label on Home, in the calendar and on the meal plan.
 * Monday grids use ISO weeks. Sunday grids count the week of January 1
 * as week one. The household can override the language's default grid.
 */
export function householdWeekNumber(date: Date, weekStartsOn: WeekStartsOn): number {
  return getWeek(date, { weekStartsOn, firstWeekContainsDate: weekStartsOn === 1 ? 4 : 1 });
}
