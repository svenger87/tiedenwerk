"use client";

import { useMemo } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { HomeData } from "@/hooks/use-home-data";
import { useTimeFormat } from "@/hooks/use-time-format";
import { toFamilyWall } from "@/lib/family-wall-time";
import { todayStripEvents } from "@/lib/home-data";
import { cn } from "@/lib/utils";
import { personText } from "@/lib/person-color";

/** The built-in row and a custom Home use the same local dates, colours and labels. */
export function useTodayStripPills(
  { events, people, today, zone }: Pick<HomeData, "events" | "people" | "today" | "zone">,
  minute: number,
) {
  const t = useTranslations("upcomingEvents");
  const { formatTime } = useTimeFormat();
  return useMemo(() => todayStripEvents(events, today, zone, minute).map((e) => {
    const personId = e.person_id || e.calendar?.person_id;
    const person = personId ? people?.find((p) => p.id === personId) : undefined;
    return {
      id: e.id,
      time: e.all_day ? t("allDayBadge") : formatTime(toFamilyWall(e.start_at, zone)),
      title: e.title,
      color: person?.color || e.calendar?.color || "hsl(var(--primary))",
    };
  }), [events, people, today, zone, minute, formatTime, t]);
}

export interface TodayStripPillProps {
  /** Omitted in the hidden measuring row. */
  eventId?: string;
  time: string;
  title: string;
  color: string;
  className?: string;
}

export function TodayStripPill({ eventId, time, title, color, className }: TodayStripPillProps) {
  const classes = cn(
    "inline-flex min-h-[48px] max-w-full shrink-0 items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5 elev-sm",
    "transition-colors hover:border-primary/60 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
    className
  );
  const content = (
    <>
      <span className="shrink-0 text-sm font-bold tabular-nums" style={{ color: personText(color) }}>
        {time}
      </span>
      <span className="truncate text-sm font-medium">{title}</span>
    </>
  );
  return eventId ? (
    <Link href={`/calendar?event=${encodeURIComponent(eventId)}`} prefetch={false} title={title} className={classes}>
      {content}
    </Link>
  ) : (
    <div className={classes}>{content}</div>
  );
}
