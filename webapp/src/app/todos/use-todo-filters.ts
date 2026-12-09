import { useState } from "react";
import { useBrowserValue } from "@/hooks/use-browser-value";
import { useFamilyStore } from "@/stores/family-store";

/** Where this screen keeps the person it last showed the tasks of, per family. */
export const PERSON_FILTER_KEY = "tiedenwerk:todos:person";

function readStoredPerson(familyId: string | undefined): string | null {
  if (!familyId) return null;
  try {
    return window.localStorage.getItem(`${PERSON_FILTER_KEY}:${familyId}`);
  } catch {
    // No storage (a private window, blocked site data): everyone's it is.
    return null;
  }
}

/**
 * Who, open or done, and repeating or not: the list's three filters. The
 * person is remembered on this screen -- a child's tablet that only ever
 * shows "my tasks" opens on them -- the other two start over each visit.
 */
export function useTodoFilters() {
  const familyId = useFamilyStore((state) => state.family?.id);
  const stored = useBrowserValue(() => readStoredPerson(familyId), null);
  const [picked, setPicked] = useState<string | null>(null);
  const filterPerson = picked ?? stored ?? "all";
  const setFilterPerson = (value: string) => {
    setPicked(value);
    if (!familyId) return;
    try {
      const key = `${PERSON_FILTER_KEY}:${familyId}`;
      if (value === "all") window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch {
      // As above: the choice holds until the page is reloaded.
    }
  };
  const [filterStatus, setFilterStatus] = useState<"all" | "active" | "completed">("all");
  const [filterRecurrence, setFilterRecurrence] = useState<"all" | "recurring" | "once">("all");
  return {
    filterPerson, setFilterPerson,
    filterStatus, setFilterStatus,
    filterRecurrence, setFilterRecurrence,
  };
}

export type TodoFilters = ReturnType<typeof useTodoFilters>;
