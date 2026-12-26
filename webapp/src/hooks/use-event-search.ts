import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { EventWithCalendar } from "@/hooks/use-queries";
import { searchCalendarEvents, SEARCH_MIN_LENGTH } from "@/lib/calendar-search";
import { createClient } from "@/lib/db/client";
import { useFamilyStore } from "@/stores/family-store";

/** A search goes out when the typing pauses, not once per letter. */
const TYPING_PAUSE_MS = 250;

/** The calendar's search (lib/calendar-search.ts), while `query` is long enough to be one. */
export function useEventSearch(query: string, limit: number, now: () => Date) {
  const { family } = useFamilyStore();
  const wanted = query.trim();
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setSettled(wanted), TYPING_PAUSE_MS);
    return () => clearTimeout(id);
  }, [wanted]);
  const active = wanted.length >= SEARCH_MIN_LENGTH;

  const result = useQuery({
    // Under ["events", familyId], so realtime and every edit refresh it.
    queryKey: ["events", family?.id ?? "", "search", settled, limit],
    queryFn: () => searchCalendarEvents<EventWithCalendar>(createClient(), family!.id, settled, now(), limit),
    enabled: active && settled.length >= SEARCH_MIN_LENGTH && !!family?.id,
    // While the next letter or "show more" is on its way, the last hits stay; those of another search do not.
    placeholderData: (previous, query) => {
      const before = query?.queryKey[3];
      return typeof before === "string" && (settled.startsWith(before) || before.startsWith(settled)) ? previous : undefined;
    },
  });
  const data = active && settled.length >= SEARCH_MIN_LENGTH ? result.data : undefined;
  return { hits: data?.hits ?? [], total: data?.total ?? 0, searching: active && !data && !result.isError };
}
