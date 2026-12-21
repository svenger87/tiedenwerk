"use client";

import { useWeekStart } from "@/hooks/use-week-start";
import { householdWeekNumber } from "@/lib/week-number";
import { useTranslations } from "next-intl";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Badge } from "@/components/ui/badge";
import { withClock, type ClockNow } from "@/components/widgets/clock";
import { useIntlLocale } from "@/hooks/use-intl-locale";

export interface DateAndWeekProps {
  /** Placement only (margins, alignment); the widget sets no outer spacing. */
  className?: string;
  /**
   * Drawn at the font size it is given (1em, the week badge to match)
   * instead of Home's fixed size: for a widget fitting it to its box.
   */
  scaled?: boolean;
  /** Scaled only: the week badge is a 48px touch target (the default); off in a box flatter than that. */
  target?: boolean;
  /** Scaled only: show the week badge (the default); off in a box too small for it. */
  week?: boolean;
}

function DateAndWeekFace({ className = "", scaled = false, target = true, week = true, now }: DateAndWeekProps & { now: ClockNow }) {
  const t = useTranslations("clock");
  const intlLocale = useIntlLocale();
  const { date } = now;

  const formattedDate = date.toLocaleDateString(intlLocale, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const { weekStartsOn } = useWeekStart();
  const weekNumber = householdWeekNumber(date, weekStartsOn);

  return (
    <div
      className={`flex items-center ${scaled ? "gap-[0.6em]" : "gap-3"} ${className}`}
    >
      <p className={`text-kiosk-label ${scaled ? "text-[1em] whitespace-nowrap" : "text-base"} text-primary tabular-nums`}>
        {formattedDate}
      </p>
      {(!scaled || week) && <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className={`bg-transparent border-0 p-0 m-0 touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-month-primary/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background rounded-md${scaled && target ? " inline-flex min-h-[48px] min-w-[48px] items-center justify-center" : ""}`}
            aria-label={t("tooltipWeekFull", { number: weekNumber })}
          >
            <Badge
              variant="outline"
              className={`${scaled ? "text-[0.87em] whitespace-nowrap" : "text-xs"} cursor-pointer hover:bg-white/5`}
            >
              {t("weekShort", { number: weekNumber })}
            </Badge>
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="bottom"
          align="center"
          sideOffset={8}
          className="w-auto p-3 text-sm"
        >
          <p>{t("tooltipWeekFull", { number: weekNumber })}</p>
        </PopoverContent>
      </Popover>}
    </div>
  );
}

/** Home's date widget: weekday, day and month, and the week number beside it. */
export const DateAndWeek = withClock<DateAndWeekProps>(DateAndWeekFace);
