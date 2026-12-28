"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/db/client";
import { useFamilyStore } from "@/stores/family-store";
import { mondayOf, type ScheduleChange } from "@/lib/timetable-day";
import { queryKeys, requireFamilyId } from "./use-queries";

/**
 * The family's one-day changes to the timetable (`schedule_changes`), from
 * the Monday of the week `today` is in. Every screen that shows lessons asks
 * for the same rows, so they share one read.
 */
export function useScheduleChanges(today: string) {
  const db = createClient();
  const { family } = useFamilyStore();
  const from = mondayOf(today);

  return useQuery({
    queryKey: [...queryKeys.scheduleChanges(family?.id ?? ""), from],
    queryFn: async () => {
      const { data, error } = await db
        .from("schedule_changes")
        .select("person_id, day, period, start_time, end_time, cancelled, subject, room, note")
        .eq("family_id", requireFamilyId(family))
        .gte("day", from)
        .order("day");
      if (error) throw error;
      return data as ScheduleChange[];
    },
    enabled: !!family?.id,
  });
}

/** What a lesson is named by: one child's period on one day. */
export type ChangedLesson = Pick<ScheduleChange, "person_id" | "day" | "period">;

/** Write down what is different about one lesson on one day, over what was written for it before. */
export function useSaveScheduleChange() {
  const db = createClient();
  const queryClient = useQueryClient();
  const { family } = useFamilyStore();

  return useMutation({
    mutationFn: async (change: ScheduleChange) => {
      const { error } = await db
        .from("schedule_changes")
        .upsert({ family_id: requireFamilyId(family), ...change }, { onConflict: "person_id,day,period" });
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.scheduleChanges(requireFamilyId(family)) }),
  });
}

/** Back to the regular timetable for one lesson on one day. */
export function useClearScheduleChange() {
  const db = createClient();
  const queryClient = useQueryClient();
  const { family } = useFamilyStore();

  return useMutation({
    mutationFn: async ({ person_id, day, period }: ChangedLesson) => {
      const { error } = await db
        .from("schedule_changes")
        .delete()
        .eq("family_id", requireFamilyId(family))
        .eq("person_id", person_id)
        .eq("day", day)
        .eq("period", period);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.scheduleChanges(requireFamilyId(family)) }),
  });
}
