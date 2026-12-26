"use client";

import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Calendar, Person } from "@/types/database";

/** The calendar an event goes to: whose it is, and which one is the default. */
export function CalendarSelect({
  id,
  value,
  onChange,
  calendars,
  people,
  defaultCalendarId,
}: {
  id: string;
  value: string;
  onChange: (calendarId: string) => void;
  calendars: Calendar[];
  people: Person[];
  defaultCalendarId?: string | null;
}) {
  const t = useTranslations("calendar");
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="h-11" data-calendar-select>
        <SelectValue placeholder={t("fieldCalendarPlaceholder")} />
      </SelectTrigger>
      <SelectContent>
        {calendars.map((calendar) => {
          const calendarPerson = calendar.person_id ? people.find((p) => p.id === calendar.person_id) : null;
          return (
            <SelectItem key={calendar.id} value={calendar.id}>
              <div className="flex items-center gap-2">
                <div className="size-3 rounded-full" style={{ backgroundColor: calendar.color || "#3b82f6" }} />
                {calendar.name}
                {calendarPerson && <span className="text-xs text-muted-foreground">({calendarPerson.name})</span>}
                {calendar.id === defaultCalendarId && (
                  <Badge variant="outline" className="text-xs ml-1">{t("defaultBadge")}</Badge>
                )}
              </div>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}
