"use client";

import { toast } from "sonner";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { EventChangedError, useUpdateEvent, useUpdateEventSeries, type EventWithCalendar } from "@/hooks/use-queries";
import type { FamilyTime } from "@/hooks/use-family-time";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { useTimeFormat } from "@/hooks/use-time-format";
import { daysBetween, shiftDays, timesAfterDrag, type EventTimes, type Span } from "@/lib/calendar-drag";
import { lastCoveredInstant, spansSeveralDays, type CalendarEvent } from "@/lib/calendar-event";
import { createClient } from "@/lib/db/client";
import { familyNow, fromFamilyWall, toFamilyWall } from "@/lib/family-wall-time";
import { formatDay } from "@/lib/format-day";
import { showUndoToast } from "@/lib/undo-toast";
import { useFamilyStore } from "@/stores/family-store";

export interface EventMove {
  event: CalendarEvent;
  /** The row the event was drawn from when it was picked up. */
  row: EventWithCalendar;
  after: Span;
}

/** The calendar page's question for a repeating event; `cancel` when it is closed without an answer. */
export type AskScope = (ask: { kind: "edit"; run: (scope: "this" | "following" | "all") => Promise<void>; cancel: () => void }) => void;

const db = () => createClient();

async function readSeries(id: string) {
  const { data, error } = await db()
    .from("event_series")
    .select("title, location, person_id, rule, time_zone, first_start_at, first_end_at, revision")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new EventChangedError();
  return data;
}
type Series = Awaited<ReturnType<typeof readSeries>>;

/** What "All events" sends besides the times: the series' own fields, so an occurrence with a title of its own does not rename the rest. */
const fieldsOf = ({ title, location, person_id }: Series) => ({ title, location, person_id });

/**
 * The change that takes "All events" back: made on the first occurrence the
 * move wrote, by as many days the other way, with the repeat and the times the
 * series had.
 */
async function wayBack(seriesId: string, series: Series, moved: { from: string; to: string }) {
  const zone = series.time_zone;
  const from = toFamilyWall(moved.from, zone);
  const shift = daysBetween(from, toFamilyWall(moved.to, zone));
  // planUpdate (lib/event-series.ts): made again from the occurrence, or from today if that is earlier.
  const today = familyNow(zone);
  const cut = from < today ? from : today;
  const firstDay = new Date(cut.getFullYear(), cut.getMonth(), cut.getDate() + Math.min(shift, 0));
  const { data, error } = await db()
    .from("events")
    .select("id, start_at, all_day")
    .eq("series_id", seriesId)
    .eq("series_exception", false)
    .gte("start_at", fromFamilyWall(firstDay, zone).toISOString())
    .order("start_at")
    .limit(1);
  if (error) throw error;
  const first = data?.[0];
  if (!first) throw new EventChangedError();
  const template = { start: toFamilyWall(series.first_start_at, zone), end: toFamilyWall(series.first_end_at, zone) };
  const was = shiftDays(template, daysBetween(template.start, toFamilyWall(first.start_at, zone)) - shift);
  return {
    occurrence_id: first.id,
    start_at: fromFamilyWall(was.start, zone).toISOString(),
    end_at: fromFamilyWall(was.end, zone).toISOString(),
    all_day: !!first.all_day,
    rule: series.rule,
  };
}

/**
 * Saves an event that was moved by hand, with the mutations the edit form
 * uses, so Google, CalDAV and "not sent" notes work the same way. Only its
 * times go out, and only while it is still where it was picked up.
 */
export function useMoveEvent({ familyTime, askScope, showAt, showSaved, onSettled }: {
  familyTime: FamilyTime;
  askScope: AskScope;
  showAt: (event: CalendarEvent) => void;
  showSaved: (event: CalendarEvent) => void;
  /** The event is where it now belongs; `putBack` when that is its old place. */
  onSettled: (event: CalendarEvent, putBack: boolean) => void;
}) {
  const t = useTranslations("calendar.drag");
  const tCommon = useTranslations("common");
  const intlLocale = useIntlLocale();
  const { formatTime } = useTimeFormat();
  const queryClient = useQueryClient();
  const { family } = useFamilyStore();
  const updateEvent = useUpdateEvent();
  const updateSeries = useUpdateEventSeries();

  const day = (d: Date) => formatDay(d, intlLocale, "dayMonth");
  const whereNow = (event: CalendarEvent) => {
    if (spansSeveralDays(event)) return t("movedDays", { title: event.title, from: day(event.start), to: day(lastCoveredInstant(event)) });
    if (event.allDay) return t("movedDay", { title: event.title, day: day(event.start) });
    return t("moved", { title: event.title, day: day(event.start), start: formatTime(event.start), end: formatTime(event.end) });
  };
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["events", family?.id ?? ""] });

  /** One event, whose undo is guarded by what the save left behind. */
  const moveOne = async (row: EventWithCalendar, times: EventTimes) => {
    const saved = await updateEvent.mutateAsync({ id: row.id, ...times, onlyIf: { start_at: row.start_at, end_at: row.end_at } });
    return async () => {
      await updateEvent.mutateAsync({
        id: row.id,
        start_at: row.start_at,
        end_at: row.end_at,
        all_day: row.all_day,
        starts_on: row.starts_on,
        ends_on: row.ends_on,
        onlyIf: { start_at: saved.start_at, end_at: saved.end_at },
      });
    };
  };

  const moveAll = async (seriesId: string, row: EventWithCalendar, times: EventTimes) => {
    const series = await readSeries(seriesId);
    const { data: now, error } = await db().from("events").select("start_at, end_at").eq("id", row.id).maybeSingle();
    if (error) throw error;
    if (now?.start_at !== row.start_at || now.end_at !== row.end_at) throw new EventChangedError();
    const change = { series_id: seriesId, ...fieldsOf(series) };
    await updateSeries.mutateAsync({ ...change, occurrence_id: row.id, start_at: times.start_at, end_at: times.end_at, all_day: times.all_day });
    // An occurrence changed on its own before is left alone by the series: it goes where it was dropped by itself.
    const undoOne = row.series_exception ? await moveOne(row, times) : null;
    return async () => {
      if ((await readSeries(seriesId)).revision !== series.revision + 1) throw new EventChangedError();
      await undoOne?.();
      await updateSeries.mutateAsync({ ...change, ...(await wayBack(seriesId, series, { from: row.start_at, to: times.start_at })) });
    };
  };

  return ({ event, row, after }: EventMove) => {
    const times = timesAfterDrag(row, event, after, familyTime.fromWall);
    const shown: CalendarEvent = event.allDay
      ? { ...event, ...after }
      : { ...event, start: familyTime.toWall(times.start_at), end: familyTime.toWall(times.end_at) };
    showAt(shown);

    const save = async (write: () => Promise<() => Promise<void>>) => {
      let undo: () => Promise<void>;
      try {
        // React Query would hold the save until the network is back, and the event with it.
        if (!onlineManager.isOnline()) throw new Error("offline");
        undo = await write();
      } catch (error) {
        console.warn("Moving the event failed:", error);
        toast.error(t(error instanceof EventChangedError ? "changed" : "failed", { title: event.title }));
        showSaved(shown);
        onSettled(event, true);
        void refresh();
        return;
      }
      showUndoToast({
        id: `event-moved-${event.id}`,
        message: whereNow(shown),
        undoLabel: tCommon("undo"),
        errorMessage: tCommon("undoFailed"),
        onUndo: async () => {
          const back = { ...event };
          showAt(back);
          try {
            await undo();
          } catch (error) {
            if (!(error instanceof EventChangedError)) throw error;
            toast.error(t("changed", { title: event.title }));
          } finally {
            await refresh();
            showSaved(back);
          }
        },
      });
      onSettled(shown, false);
      await refresh();
      showSaved(shown);
    };

    const seriesId = event.series_id;
    if (!seriesId) return void save(() => moveOne(row, times));
    askScope({
      kind: "edit",
      run: (scope) => save(() => (scope === "this" ? moveOne(row, times) : moveAll(seriesId, row, times))),
      cancel: () => {
        showSaved(shown);
        onSettled(event, true);
      },
    });
  };
}
