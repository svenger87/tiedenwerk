"use client";

import { motion } from "framer-motion";
import { Backpack, Clock, PartyPopper } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ChecklistItem } from "@/components/checklist-item";
import { personText } from "@/lib/person-color";
import { cellKind, type Lesson, type PeriodRow } from "@/lib/timetable";
import type { SchoolDayStatus } from "@/lib/school-day-rule";
import type { SubjectStyle } from "@/hooks/use-subject-style";
import { cn } from "@/lib/utils";

/*
  The timetable page's two views of a child's school week, drawn the way the
  room screen draws a room: rounded tiles on a card, the thing that matters
  now leading, nothing that only decorates.

    FocusDay   the day the page leads with (today, or after school the next
               school day): its lessons as tiles, the current one marked,
               and what goes in the bag beside them, as tick boxes.
    WeekView   the week: a grid from `md`, one card per day on a phone.

  `wall` is the portrait kitchen panel (1080×1920): bigger type and taller
  targets, read from two metres away. The data is the page's; these only
  draw it.
*/

export interface FocusDayProps {
  wall: boolean;
  /** "Heute, Dienstag", "Morgen, Mittwoch", "Nächster Schultag: …". */
  title: string;
  /** The day shown, YYYY-MM-DD. */
  date: string;
  /** Today, or the next school day. */
  kind: "today" | "next";
  rows: PeriodRow[];
  lessons: Lesson[];
  /** The period running now; only when `kind` is today. */
  currentPeriod: number | null;
  /** Now on the family's clock, "HH:MM": lessons already over are dimmed. */
  now: string;
  style: SubjectStyle;
  formatTime: (hhmm: string) => string;
  packHeading: string;
  pack: { subject: string; items: string[] }[];
  packed: ReadonlySet<string>;
  onTogglePacked: (key: string) => void;
}

export function FocusDay({
  wall,
  title,
  date,
  kind,
  rows,
  lessons,
  currentPeriod,
  now,
  style,
  formatTime,
  packHeading,
  pack,
  packed,
  onTogglePacked,
}: FocusDayProps) {
  const t = useTranslations("schedule");
  const items = pack.flatMap((p) => p.items.map((item) => ({ subject: p.subject, item, key: `${p.subject}:${item}` })));
  const packedCount = items.filter((i) => packed.has(i.key)).length;
  const dayRows = rows.filter((r) => cellKind(lessons, r) !== "none");

  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.06 }}
      aria-labelledby="focus-day-title"
      data-focus-day={date}
      data-focus-kind={kind}
      className={cn("grid gap-4", wall ? "grid-cols-[3fr_2fr] gap-6" : "md:grid-cols-[3fr_2fr]")}
    >
      {/* The day's lessons */}
      <Card className="overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-border/50 px-4 py-3">
          <h2
            id="focus-day-title"
            className={cn("font-display font-semibold", wall ? "text-3xl" : "text-xl")}
            {...(kind === "next" ? { "data-next-school-day": date } : {})}
          >
            {title}
          </h2>
          <Badge variant="outline" className={cn("shrink-0", wall ? "text-base" : "text-xs")}>
            {t("tomorrowPeriodCount", { count: lessons.length })}
          </Badge>
        </div>
        <ol className={cn("flex flex-col p-3", wall ? "gap-3 p-4" : "gap-2")}>
          {dayRows.map((row) => {
            const lesson = lessons.find((l) => l.period === row.num);
            if (!lesson) {
              return (
                <li
                  key={`free-${row.num}`}
                  className={cn(
                    "flex items-center gap-3 rounded-xl border border-dashed border-border/70 px-4 text-muted-foreground",
                    wall ? "min-h-16 text-xl" : "min-h-11 text-sm",
                  )}
                >
                  <span className={cn("shrink-0 tabular-nums", wall ? "w-24" : "w-14")}>{formatTime(row.start)}</span>
                  <span>{t("freePeriodAria")}</span>
                </li>
              );
            }
            const color = style.color(lesson.subject);
            const Icon = style.icon(lesson.subject);
            const isNow = kind === "today" && currentPeriod === lesson.period;
            const over = kind === "today" && !isNow && now > lesson.end;
            return (
              <li
                key={lesson.period}
                aria-current={isNow ? "time" : undefined}
                className={cn(
                  "relative flex items-center gap-3 rounded-xl border bg-card px-4 elev-sm",
                  wall ? "min-h-20 gap-4" : "min-h-14",
                  isNow ? "border-transparent ring-2 ring-primary" : "border-border",
                  over && "opacity-55",
                )}
                style={{ borderLeft: `4px solid ${color}` }}
              >
                <span
                  className={cn("flex shrink-0 flex-col tabular-nums leading-tight", wall ? "w-24 text-lg" : "w-14 text-xs")}
                  style={{ color: personText(color) }}
                >
                  <span className="font-semibold">{formatTime(lesson.start)}</span>
                  <span className="text-muted-foreground">{formatTime(lesson.end)}</span>
                </span>
                <Icon
                  className={cn("shrink-0", wall ? "size-8" : "size-5")}
                  strokeWidth={1.75}
                  style={{ color: personText(color) }}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate font-semibold", wall ? "text-2xl" : "text-base")}>{lesson.subject}</span>
                  {lesson.room && (
                    <span className={cn("block text-muted-foreground", wall ? "text-lg" : "text-xs")}>
                      {t("roomLabel", { room: lesson.room })}
                    </span>
                  )}
                </span>
                {isNow && (
                  <Badge className={cn("shrink-0", wall ? "text-base" : "text-xs")} style={{ backgroundColor: color }}>
                    {t("nowBadge")}
                  </Badge>
                )}
              </li>
            );
          })}
        </ol>
      </Card>

      {/* What goes in the bag for that day */}
      <Card className="overflow-hidden self-start">
        <div className="flex items-center justify-between gap-3 border-b border-border/50 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Backpack className={cn("shrink-0 text-primary", wall ? "size-7" : "size-5")} strokeWidth={1.75} aria-hidden="true" />
            <h2 className={cn("font-display font-semibold", wall ? "text-2xl" : "text-lg")} data-pack-for={date}>
              {packHeading}
            </h2>
          </div>
          {items.length > 0 && (
            <span className={cn("shrink-0 tabular-nums text-muted-foreground", wall ? "text-lg" : "text-xs")}>
              {t("packProgress", { packed: packedCount, total: items.length })}
            </span>
          )}
        </div>
        {items.length === 0 ? (
          <p className={cn("px-4 py-4 text-muted-foreground", wall ? "text-xl" : "text-sm")}>{t("packNothing")}</p>
        ) : (
          <div className={cn("flex flex-col p-3", wall ? "gap-3 p-4" : "gap-2")}>
            {items.map(({ subject, item, key }) => {
              const color = style.color(subject);
              return (
                <ChecklistItem
                  key={key}
                  checked={packed.has(key)}
                  onCheckedChange={() => onTogglePacked(key)}
                  color={color}
                  label={item}
                  className={wall ? "min-h-[4.5rem] gap-4 [&_button[role=checkbox]]:size-8 [&_label]:text-xl" : undefined}
                  meta={
                    <span className={cn("font-medium", wall ? "text-lg" : "text-xs")} style={{ color: personText(color) }}>
                      {subject}
                    </span>
                  }
                />
              );
            })}
          </div>
        )}
      </Card>
    </motion.section>
  );
}

export interface WeekViewProps {
  /** Monday to Friday. */
  days: { name: string; date: string; dateLabel: string; status: SchoolDayStatus | undefined; lessons: Lesson[] }[];
  rows: PeriodRow[];
  /** Today's column, 0 = Monday, or -1. */
  todayIndex: number;
  currentPeriod: number | null;
  style: SubjectStyle;
  formatTime: (hhmm: string) => string;
}

/** The week: a grid of equal columns from `md`, a card per day below it. */
export function WeekView({ days, rows, todayIndex, currentPeriod, style, formatTime }: WeekViewProps) {
  const t = useTranslations("schedule");
  const offOf = (d: WeekViewProps["days"][number]) => (d.status?.reason === "holiday" ? d.status : null);

  return (
    <>
      {/* Phone: a card per day, with rooms and the real free periods */}
      <div className="flex flex-col gap-4 md:hidden">
        {days.map((day, dayIndex) => {
          if (day.lessons.length === 0) return null;
          const isToday = dayIndex === todayIndex;
          const off = offOf(day);
          return (
            <Card
              key={day.date}
              className={cn("overflow-hidden", isToday && "ring-2 ring-primary/50")}
              data-week-day={day.date}
              data-week-day-off={off ? "true" : undefined}
              aria-current={isToday ? "date" : undefined}
            >
              <div className={cn("flex items-center justify-between gap-2 border-b border-border/50 px-4 py-2.5", isToday && "bg-primary/10")}>
                <span className={cn("text-sm font-medium", isToday ? "text-primary" : "text-muted-foreground")}>
                  {day.name} <span className="font-normal tabular-nums">{day.dateLabel}</span>
                </span>
                {isToday && <Badge variant="secondary" className="px-1.5 text-3xs">{t("todayBadge")}</Badge>}
                {off && (
                  <Badge variant="secondary" className="min-w-0 max-w-[65%] gap-1 px-1.5 text-3xs">
                    <PartyPopper className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate">{off.holiday || t("noSchool")}</span>
                  </Badge>
                )}
              </div>
              <ul className={cn("divide-y divide-border/30", off && "opacity-50")}>
                {rows.map((row) => {
                  const kind = cellKind(day.lessons, row);
                  if (kind === "none") return null;
                  const lesson = day.lessons.find((l) => l.period === row.num);
                  if (kind === "free" || !lesson) {
                    return (
                      <li key={row.num} className="flex items-center gap-3 px-4 py-2.5 text-sm text-muted-foreground">
                        <span className="w-12 shrink-0 text-xs tabular-nums">{formatTime(row.start)}</span>
                        <span className="flex-1 rounded-lg border border-dashed border-border/70 px-2.5 py-1.5">{t("freePeriodAria")}</span>
                      </li>
                    );
                  }
                  const color = style.color(lesson.subject);
                  const Icon = style.icon(lesson.subject);
                  const isNow = isToday && currentPeriod === lesson.period;
                  return (
                    <li
                      key={row.num}
                      aria-current={isNow ? "time" : undefined}
                      className={cn("flex items-center gap-3 px-4 py-2.5", isNow && "bg-primary/10")}
                    >
                      <span className="w-12 shrink-0 text-xs tabular-nums text-muted-foreground">{formatTime(lesson.start)}</span>
                      <span
                        className="flex min-w-0 flex-1 items-center gap-2 rounded-lg p-2.5"
                        style={{ backgroundColor: `${color}15`, borderLeft: `3px solid ${color}` }}
                      >
                        <Icon className="size-4 shrink-0" strokeWidth={1.75} style={{ color: personText(color) }} aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium" style={{ color: personText(color) }}>{lesson.subject}</span>
                          {lesson.room && <span className="block text-3xs text-muted-foreground">{t("roomLabel", { room: lesson.room })}</span>}
                        </span>
                        {isNow && (
                          <Badge className="px-1.5 py-0 text-3xs" style={{ backgroundColor: color }}>{t("nowBadge")}</Badge>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </Card>
          );
        })}
      </div>

      {/* From md: the week as a grid of five equal columns */}
      <Card className="hidden overflow-hidden md:block">
        <table className="w-full table-fixed border-collapse">
          <thead>
            <tr>
              <th scope="col" className="w-20 border-b border-border/50 p-3 text-left text-xs font-medium text-muted-foreground">
                <Clock className="size-4" aria-hidden="true" />
              </th>
              {days.map((day, index) => {
                const off = offOf(day);
                const isToday = index === todayIndex;
                return (
                  <th
                    key={day.date}
                    scope="col"
                    data-week-day={day.date}
                    data-week-day-off={off ? "true" : undefined}
                    aria-current={isToday ? "date" : undefined}
                    className={cn(
                      "border-b border-border/50 p-3 text-center text-sm font-medium",
                      isToday ? "bg-primary/5 text-primary" : "text-muted-foreground",
                    )}
                  >
                    <span className="block">{day.name}</span>
                    <span className="block text-3xs font-normal tabular-nums">{day.dateLabel}</span>
                    {off && (
                      <span className="mt-0.5 flex items-center justify-center gap-1 text-3xs font-normal">
                        <PartyPopper className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                        <span className="truncate">{off.holiday || t("noSchool")}</span>
                      </span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.num} className="border-b border-border/30 last:border-0">
                <th scope="row" className="p-3 text-left align-top text-xs font-normal text-muted-foreground">
                  <span className="block font-medium tabular-nums">{row.num}.</span>
                  <span className="block text-3xs tabular-nums">{formatTime(row.start)}</span>
                </th>
                {days.map((day, dayIndex) => {
                  const kind = cellKind(day.lessons, row);
                  const lesson = day.lessons.find((l) => l.period === row.num);
                  const isToday = dayIndex === todayIndex;
                  const isNow = isToday && !!lesson && currentPeriod === lesson.period;
                  const off = offOf(day);
                  return (
                    <td key={day.date} className={cn("p-1.5 align-top", isToday && "bg-primary/5", off && "opacity-50")}>
                      {lesson ? (
                        <div
                          aria-current={isNow ? "time" : undefined}
                          className={cn(
                            "relative min-h-[3.25rem] rounded-lg p-2.5",
                            isNow && "ring-2 ring-primary ring-offset-2 ring-offset-background",
                          )}
                          style={{
                            backgroundColor: `${style.color(lesson.subject)}15`,
                            borderLeft: `3px solid ${style.color(lesson.subject)}`,
                          }}
                        >
                          <div className="flex items-center gap-1.5">
                            {(() => {
                              const Icon = style.icon(lesson.subject);
                              return (
                                <Icon className="size-3.5 shrink-0" strokeWidth={1.75} style={{ color: personText(style.color(lesson.subject)) }} aria-hidden="true" />
                              );
                            })()}
                            <span className="truncate text-sm font-medium" style={{ color: personText(style.color(lesson.subject)) }}>
                              {lesson.subject}
                            </span>
                          </div>
                          {lesson.room && <div className="truncate text-3xs text-muted-foreground">{t("roomLabel", { room: lesson.room })}</div>}
                          {/* On the tile's corner, not under the name: the row keeps its height when a lesson starts. */}
                          {isNow && (
                            <Badge
                              className="absolute -top-2 right-1.5 px-1.5 py-0 text-3xs"
                              style={{ backgroundColor: style.color(lesson.subject) }}
                            >
                              {t("nowBadge")}
                            </Badge>
                          )}
                        </div>
                      ) : kind === "free" ? (
                        <div className="flex min-h-[3.25rem] items-center justify-center rounded-lg border border-dashed border-border/60 text-3xs text-muted-foreground">
                          {t("freePeriodAria")}
                        </div>
                      ) : null}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
