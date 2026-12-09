"use client";

import { useTranslations } from "next-intl";
import { format } from "date-fns";
import { Calendar as CalendarIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { useDateFnsLocale } from "@/hooks/use-intl-locale";
import { withStart, type EventFormTimes } from "@/lib/calendar-event-form";

interface EventFormFieldsProps {
  /** Prefix for the inputs' ids: "add" or "edit". */
  idPrefix: string;
  value: EventFormTimes;
  onChange: (value: EventFormTimes) => void;
  /** Today on the family's clock, for the pickers' "today" mark. */
  today: Date;
}

/*
  "All day", then a start and an end, each a day and — for a timed event — a
  time. One date for a timed event, with the end built on it, is what cut a
  three-day trip to its first day on every save and made an evening past
  midnight impossible to enter. Moving the start moves the end with it, so
  the event keeps its length (lib/calendar-event-form.ts).
*/
export function EventFormFields({ idPrefix, value, onChange, today }: EventFormFieldsProps) {
  const t = useTranslations("calendar");
  const dateLocale = useDateFnsLocale();

  const dayButton = (which: "start" | "end") => {
    const date = which === "start" ? value.startDate : value.endDate;
    return (
      <Popover>
        <PopoverTrigger asChild>
          <Button
            id={`${idPrefix}-${which}-date`}
            variant="outline"
            className="h-11 min-w-0 flex-1 justify-start text-left font-normal"
            aria-label={`${which === "start" ? t("fieldStart") : t("fieldEnd")}: ${format(date, "PPPP", { locale: dateLocale })}`}
          >
            <CalendarIcon className="mr-2 size-4 shrink-0" />
            <span className="truncate">{format(date, value.allDay ? "EEE, P" : "EEE, PP", { locale: dateLocale })}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            today={today}
            mode="single"
            selected={date}
            onSelect={(picked) => {
              if (!picked) return;
              if (which === "start") onChange(withStart(value, { date: picked }));
              else onChange({ ...value, endDate: picked });
            }}
            disabled={which === "end" ? (d) => d < value.startDate : undefined}
            initialFocus
          />
        </PopoverContent>
      </Popover>
    );
  };

  return (
    <>
      <div className="flex items-center justify-between">
        <Label htmlFor={`${idPrefix}-allDay`}>{t("fieldAllDay")}</Label>
        <Switch
          aria-label={t("fieldAllDay")}
          id={`${idPrefix}-allDay`}
          checked={value.allDay}
          onCheckedChange={(checked) =>
            // All day → timed: one day's 09:00–10:00, as before, not Fri 09:00 to Sun 10:00.
            onChange(checked ? { ...value, allDay: true } : { ...value, allDay: false, endDate: value.startDate })
          }
        />
      </div>

      {(["start", "end"] as const).map((which) => (
        <div key={which} className="flex flex-col gap-2" data-form-row={which}>
          <Label htmlFor={`${idPrefix}-${which}-date`}>{which === "start" ? t("fieldStart") : t("fieldEnd")}</Label>
          <div className="flex gap-2">
            {dayButton(which)}
            {!value.allDay && (
              <Input
                id={`${idPrefix}-${which}-time`}
                type="time"
                aria-label={which === "start" ? t("fieldStartTime") : t("fieldEndTime")}
                className="h-11 w-32 shrink-0"
                value={which === "start" ? value.startTime : value.endTime}
                onChange={(e) =>
                  onChange(
                    which === "start" ? withStart(value, { time: e.target.value }) : { ...value, endTime: e.target.value },
                  )
                }
              />
            )}
          </div>
        </div>
      ))}
    </>
  );
}
