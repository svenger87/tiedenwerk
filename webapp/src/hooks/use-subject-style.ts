"use client";

import { useMemo } from "react";
import type { LucideIcon } from "lucide-react";
import { useSubjects } from "@/hooks/use-queries";
import { UNKNOWN_SUBJECT_COLOR, subjectIconByName } from "@/lib/subject-style";

export interface SubjectStyle {
  /** The subject's colour, raw (mix it through personText for text). */
  color: (name: string) => string;
  icon: (name: string) => LucideIcon;
}

/**
 * The family's subjects as colour and icon by name, for every screen that
 * draws a lesson: the timetable page, Home's card and Home's box
 * (lib/subject-style.ts says why there is one source).
 */
export function useSubjectStyle(): SubjectStyle {
  const { data: subjects } = useSubjects();
  return useMemo(() => {
    const byName = new Map((subjects ?? []).map((s) => [s.name, s]));
    return {
      color: (name: string) => byName.get(name)?.color || UNKNOWN_SUBJECT_COLOR,
      icon: (name: string) => subjectIconByName(byName.get(name)?.icon),
    };
  }, [subjects]);
}
