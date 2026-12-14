"use client";

import { TYPE } from "@/components/type-scale";
import { type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { differenceInMinutes, isBefore, isWithinInterval } from "date-fns";
import { Cake, CalendarDays, Loader2, MapPin, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useTimeFormat } from "@/hooks/use-time-format";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { formatDay } from "@/lib/format-day";
import { personText } from "@/lib/person-color";
import { birthdayKeyOfEvent } from "@/lib/birthday-list";
import { dayListEntries, type DayListWhen } from "@/lib/calendar-day-list";
import type { CalendarEvent } from "@/lib/calendar-event";

/*
  One list for a day: when, what, who, where. It replaces the 180px mini
  timeline and the separate "Details" list beside it, where 18px blocks for a
  15-hour day cut titles to nothing, and a long title pushed half the panel
  out of view. Here a title wraps, a place wraps, and the list is as tall as
  the day it shows: the page scrolls, not a box inside it.

  Two looks: the page's, and the wall's, which has roomier rows. The type is
  the same in both (TYPE: the wall uses every screen's sizes, owner 2026-12-10).
*/
const LOOK = {
  default: {
    list: "gap-2",
    row: "gap-3 p-3 rounded-xl",
    when: "text-sm",
    whenSub: "text-xs",
    title: TYPE.rowTitle,
    meta: "text-sm gap-x-3 gap-y-1",
    icon: "size-3.5",
    dot: "size-2",
  },
  wall: {
    list: "gap-2",
    row: "gap-4 px-4 py-2.5 rounded-xl",
    when: "text-sm",
    whenSub: "text-xs",
    title: TYPE.rowTitle,
    meta: "text-sm gap-x-4 gap-y-0.5",
    icon: "size-3.5",
    dot: "size-2.5",
  },
} as const;

export type DayListSize = keyof typeof LOOK;

interface Person {
  id: string;
  name: string;
  color: string;
}

interface DayEventListProps {
  day: Date;
  events: CalendarEvent[];
  people: Person[] | undefined;
  /** Now on the family's clock: what is on now, what is next, what is over. */
  now: Date;
  onOpenEvent: (event: CalendarEvent) => void;
  size?: DayListSize;
}

/** The day's events, all-day ones first. Nothing when there are none: the caller says so in its own words. */
export function DayEventList({ day, events, people, now, onOpenEvent, size = "default" }: DayEventListProps) {
  const t = useTranslations("calendar");
  const { formatTime, use24Hour } = useTimeFormat();
  const look = LOOK[size];
  const intlLocale = useIntlLocale();
  const weekdayShort = (d: Date) => d.toLocaleDateString(intlLocale, { weekday: "short" });
  const entries = dayListEntries(events, day);
  if (entries.length === 0) return null;

  const whenText = (when: DayListWhen): { main: string; sub?: string } => {
    switch (when.kind) {
      case "allDay":
        return { main: t("allDayBadge") };
      case "from":
        return { main: formatTime(when.start), sub: t("dayList.until", { time: weekdayShort(when.lastDay) }) };
      case "until":
        return { main: t("dayList.until", { time: formatTime(when.end) }) };
      case "range":
        return { main: formatTime(when.start), sub: formatTime(when.end) };
    }
  };

  return (
    <ul className={`flex flex-col ${look.list}`} data-day-list>
      {entries.map(({ event, when }) => {
        const person = event.person_id ? people?.find((p) => p.id === event.person_id) : undefined;
        const timed = when.kind !== "allDay";
        const ongoing = timed && isWithinInterval(now, { start: event.start, end: event.end });
        const over = timed && !ongoing && isBefore(event.end, now);
        const minutesUntil = timed && isBefore(now, event.start) ? differenceInMinutes(event.start, now) : 0;
        const soon = minutesUntil > 0 && minutesUntil <= 60;
        const time = whenText(when);
        const label = [
          event.title,
          time.sub && when.kind === "range" ? `${time.main} – ${time.sub}` : [time.main, time.sub].filter(Boolean).join(" "),
          person?.name,
          event.location,
          ongoing ? t("ongoingAria") : "",
        ]
          .filter(Boolean)
          .join(", ");
        return (
          <li key={event.id}>
            <button
              type="button"
              onClick={() => onOpenEvent(event)}
              aria-label={label}
              data-event-row={event.id}
              className={`flex w-full min-w-0 items-start border border-border bg-card text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${look.row} ${
                ongoing ? "ring-1 ring-primary/50" : ""
              } ${over ? "opacity-60" : ""}`}
              style={{ borderLeft: `4px solid ${event.color}` }}
            >
              {/* When: sized in em so a 12-hour "11:00 AM" fits as well as "11:00". */}
              <span
                className={`shrink-0 tabular-nums leading-tight ${look.when} ${use24Hour ? "w-[4.2em]" : "w-[5em]"}`}
              >
                {/* "Ganztägig" a size smaller, so it fits without breaking inside the word. */}
                <span
                  className={`block font-bold ${timed ? "" : look.whenSub}`}
                  style={{ color: personText(event.color) }}
                >
                  {time.main}
                </span>
                {time.sub && <span className={`block text-muted-foreground ${look.whenSub}`}>{time.sub}</span>}
              </span>
              <span className="min-w-0 flex-1">
                <span className={`flex items-start gap-1.5 break-words ${look.title}`}>
                  {event.is_waste_collection && <Trash2 className={`${look.icon} mt-1 shrink-0`} aria-hidden="true" />}
                  {birthdayKeyOfEvent(event.id) && <Cake className={`${look.icon} mt-1 shrink-0`} aria-hidden="true" />}
                  <span className="min-w-0 break-words [overflow-wrap:anywhere]">{event.title}</span>
                </span>
                {(ongoing || soon || person || event.location) && (
                  <span className={`mt-1 flex flex-wrap items-center text-muted-foreground ${look.meta}`}>
                    {ongoing && (
                      <span className="flex items-center gap-1 font-medium text-primary">
                        <span className={`${look.dot} rounded-full bg-primary`} aria-hidden="true" />
                        {t("nowBadge")}
                      </span>
                    )}
                    {soon && <span className="font-medium text-primary">{t("inMinutes", { minutes: minutesUntil })}</span>}
                    {person && (
                      <span className="flex min-w-0 items-center gap-1.5" style={{ color: personText(person.color) }}>
                        <span className={`${look.dot} shrink-0 rounded-full`} style={{ backgroundColor: person.color }} aria-hidden="true" />
                        <span className="min-w-0 break-words">{person.name}</span>
                      </span>
                    )}
                    {event.location && (
                      <span className="flex min-w-0 items-start gap-1">
                        <MapPin className={`${look.icon} mt-0.5 shrink-0`} aria-hidden="true" />
                        <span className="min-w-0 break-words [overflow-wrap:anywhere]">{event.location}</span>
                      </span>
                    )}
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

interface DayPanelProps extends Omit<DayEventListProps, "size"> {
  /** "loading" and "error" say so; they used to say "no events" while the events were still on their way. */
  state: "loading" | "error" | "ready";
  onRetry: () => void;
  /** Whether `day` is the family's today. */
  isToday: boolean;
  /** The day's public holiday and school breaks, as badges under the date. */
  markers?: ReactNode;
  /** The next few events after an empty day. */
  upcoming: { event: CalendarEvent; date: Date }[];
  onSelectDate: (date: Date) => void;
  /** Without its own date heading: the sheet that holds it has one. */
  hideHeading?: boolean;
}

/** The selected day beside or under the grid, and in the phone's day sheet. */
export function DayPanel({
  day,
  events,
  people,
  now,
  onOpenEvent,
  state,
  onRetry,
  isToday,
  markers,
  upcoming,
  onSelectDate,
  hideHeading = false,
}: DayPanelProps) {
  const t = useTranslations("calendar");
  const intlLocale = useIntlLocale();
  const { formatTime } = useTimeFormat();
  const count = state === "ready" ? dayListEntries(events, day).length : 0;

  return (
    <section aria-label={formatDay(day, intlLocale, "longWeekdayDayMonthLong")} data-day-panel>
      {!hideHeading && (
        <div className="mb-3 flex items-start justify-between gap-2">
          <h2 className={TYPE.section}>{formatDay(day, intlLocale, "longWeekdayDayMonthLong")}</h2>
          <div className="flex shrink-0 items-center gap-1.5">
            {/* By the date, not by whether a day was tapped: tapping today kept it today. */}
            {isToday && <Badge variant="secondary">{t("todayBadge")}</Badge>}
            {count > 0 && (
              <Badge variant="outline" className="tabular-nums">
                {count}
              </Badge>
            )}
          </div>
        </div>
      )}
      {markers && <div className="mb-3 flex min-w-0 flex-wrap gap-1.5">{markers}</div>}

      {state === "loading" ? (
        <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          {t("dayList.loading")}
        </p>
      ) : state === "error" ? (
        <div className="flex flex-col items-start gap-2 py-4" role="alert">
          <p className="text-sm text-muted-foreground">{t("dayList.loadFailed")}</p>
          <Button size="sm" variant="outline" onClick={onRetry}>
            {t("dayList.retry")}
          </Button>
        </div>
      ) : count > 0 ? (
        <DayEventList day={day} events={events} people={people} now={now} onOpenEvent={onOpenEvent} />
      ) : (
        <>
          <div className="flex flex-col items-center justify-center py-6 text-muted-foreground">
            <CalendarDays className="mb-2 size-8 text-primary/30" aria-hidden="true" />
            <p className="text-sm">{t("noEventsToday")}</p>
          </div>
          {upcoming.length > 0 && (
            <div className="mt-2 border-t border-border/50 pt-4">
              <p className={`mb-3 ${TYPE.label}`}>
                {t("upcomingHeading")}
              </p>
              <ul className="flex flex-col gap-2">
                {upcoming.map(({ event, date }, idx) => (
                  <li key={`${event.id}-${idx}`}>
                    <button
                      type="button"
                      onClick={() => onSelectDate(date)}
                      aria-label={`${event.title}, ${formatDay(date, intlLocale, "weekdayDayMonth")}`}
                      className="w-full rounded-lg p-2.5 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      style={{ backgroundColor: `${event.color}10`, borderLeft: `2px solid ${event.color}` }}
                    >
                      <span className={`block break-words text-foreground ${TYPE.rowTitle}`}>{event.title}</span>
                      <span className={`mt-0.5 block ${TYPE.meta}`}>
                        {formatDay(date, intlLocale, "weekdayDayMonth")}
                        {!event.allDay && ` · ${formatTime(event.start)}`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
