"use client";

import { type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { CalendarDays, Clock, Lock, MapPin, Repeat, User } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useTimeFormat } from "@/hooks/use-time-format";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { formatDay } from "@/lib/format-day";
import { lastCoveredInstant, spansSeveralDays, type CalendarEvent } from "@/lib/calendar-event";

interface EventDetailProps {
  event: CalendarEvent;
  person?: { name: string; color: string };
  /** The calendar it is in, by name. */
  calendarName?: string;
  /** A subscription: shown, not editable, and it says so. */
  readOnly: boolean;
  repeatSummary: string | null;
  /** Edit and Delete; left out for a read-only event. */
  actions?: ReactNode;
}

/** What the event sheet shows: when, how often, where, who, which calendar, and the description. */
export function EventDetail({ event, person, calendarName, readOnly, repeatSummary, actions }: EventDetailProps) {
  const t = useTranslations("calendar");
  const intlLocale = useIntlLocale();
  const { formatTime } = useTimeFormat();
  const severalDays = spansSeveralDays(event);
  const lastDay = lastCoveredInstant(event);

  // A timed trip over three days was shown as its first day, 08:00 – 16:00.
  const when = event.allDay
    ? severalDays
      ? { main: `${formatDay(event.start, intlLocale, "longWeekdayDayMonthLong")} – ${formatDay(lastDay, intlLocale, "fullDate")}`, sub: t("allDayBadge") }
      : { main: formatDay(event.start, intlLocale, "fullDate"), sub: t("allDayBadge") }
    : severalDays
      ? {
          main: `${formatDay(event.start, intlLocale, "weekdayDayMonth")}, ${formatTime(event.start)} – ${formatDay(event.end, intlLocale, "weekdayDayMonth")}, ${formatTime(event.end)}`,
          sub: null,
        }
      : { main: formatDay(event.start, intlLocale, "fullDate"), sub: `${formatTime(event.start)} – ${formatTime(event.end)}` };

  return (
    <div className="flex flex-col gap-4" data-event-detail>
      <DialogHeader>
        <div className="mb-3 h-2 w-full rounded-full" style={{ backgroundColor: event.color }} />
        <DialogTitle className="text-left text-xl leading-snug break-words [overflow-wrap:anywhere]">{event.title}</DialogTitle>
      </DialogHeader>

      <div className="flex items-start gap-3 text-muted-foreground">
        <Clock className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-medium text-foreground" data-event-when>{when.main}</p>
          {when.sub && <p className="text-sm">{when.sub}</p>}
        </div>
      </div>

      {repeatSummary && (
        <div className="flex items-start gap-3 text-muted-foreground">
          <Repeat className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          <p>{repeatSummary}</p>
        </div>
      )}

      {event.location && (
        <div className="flex items-start gap-3 text-muted-foreground">
          <MapPin className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          <p className="min-w-0 break-words">{event.location}</p>
        </div>
      )}

      {person && (
        <div className="flex items-center gap-3 text-muted-foreground">
          <User className="size-5 shrink-0" aria-hidden="true" />
          <Badge variant="outline" style={{ borderColor: person.color, color: person.color }}>
            {person.name}
          </Badge>
        </div>
      )}

      {/* The badge with the calendar's name, or on its own when the calendar has none. */}
      {(calendarName || readOnly) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground" data-event-calendar>
          <CalendarDays className="size-5 shrink-0" aria-hidden="true" />
          {calendarName && <p className="min-w-0 break-words">{calendarName}</p>}
          {readOnly && (
            <Badge variant="outline" className="gap-1 text-xs" data-read-only>
              <Lock className="size-3" aria-hidden="true" />
              {t("readOnlyBadge")}
            </Badge>
          )}
        </div>
      )}
      {readOnly && <p className="text-sm text-muted-foreground">{t("readOnlyHint")}</p>}

      {event.description && (
        <p className="whitespace-pre-line break-words border-t pt-4 text-muted-foreground">{event.description}</p>
      )}

      {actions && <div className="flex gap-2 border-t pt-4">{actions}</div>}
    </div>
  );
}
