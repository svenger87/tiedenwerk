"use client";

import { motion, AnimatePresence } from "framer-motion";
import { CheckCircle2, Circle, Calendar as CalendarIcon, Repeat, Trash2, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmDestructive } from "@/components/confirm-destructive";
import type { TodoSections } from "@/lib/todo-due";
import type { Todo } from "@/types/database";
import type { RecurrenceType } from "./todo-options";
import { TodoRow, type TodoRowProps } from "./todo-row";

export function TodosSkeleton() {
  return (
    <div className="flex flex-col gap-2 p-4" aria-hidden="true">
      {[1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="flex items-center gap-3 p-4 rounded-xl bg-white/5">
          <Skeleton className="size-6 rounded-full" />
          <div className="flex-1 flex flex-col gap-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-1/4" />
          </div>
        </div>
      ))}
    </div>
  );
}

type SectionKey = "overdue" | "recurring" | "today" | "upcoming" | "completed";

const SECTION_STYLE: Record<SectionKey, { icon: LucideIcon; accent: string }> = {
  overdue: { icon: CalendarIcon, accent: "text-destructive" },
  recurring: { icon: Repeat, accent: "text-info-strong" },
  today: { icon: CalendarIcon, accent: "text-month-primary" },
  upcoming: { icon: Circle, accent: "text-muted-foreground" },
  completed: { icon: CheckCircle2, accent: "text-success" },
};

/**
 * The tasks in their sections -- overdue, repeating and due, today,
 * upcoming, done -- one TodoRow each. Two groups: what is for today (the
 * first three) and what comes later (the last two). They stack everywhere
 * but on the kitchen's portrait wall panel, where they stand side by side
 * as two columns with headings of their own.
 */
export function TodoList({
  sections,
  completedCount,
  deletingCompleted,
  handleDeleteCompleted,
  ...rowProps
}: {
  sections: TodoSections<Todo>;
  /** One-offs ticked off: what "Delete completed" removes. */
  completedCount: number;
  deletingCompleted: boolean;
  handleDeleteCompleted: () => Promise<void>;
} & Omit<TodoRowProps, "task" | "itemIndex" | "RECURRENCE_LABELS">) {
  const t = useTranslations("todos");
  const RECURRENCE_LABELS: Record<RecurrenceType, string> = {
    once: t("recurrence.once"),
    daily: t("recurrence.daily"),
    weekly: t("recurrence.weekly"),
    biweekly: t("recurrence.biweekly"),
    monthly: t("recurrence.monthly"),
    custom: t("recurrence.custom"),
  };
  const LABEL: Record<SectionKey, string> = {
    overdue: t("sectionOverdue"),
    recurring: t("sectionRecurringDue"),
    today: t("sectionToday"),
    upcoming: t("sectionUpcoming"),
    completed: t("sectionCompleted"),
  };
  // Each section's number is its open rows -- the repeating one's ticked
  // rows count as done -- and Erledigt's its ticked-off ones, so the header
  // line above adds up from these.
  const shown: Record<SectionKey, number> = {
    overdue: sections.overdue.length,
    recurring: sections.counts.today - sections.today.length,
    today: sections.today.length,
    upcoming: sections.upcoming.length,
    completed: sections.completed.length,
  };

  let index = 0;
  const renderSection = (key: SectionKey, sIndex: number) => {
    const tasks = sections[key];
    if (tasks.length === 0) return null;
    const { icon: Icon, accent } = SECTION_STYLE[key];
    const headingId = `todo-section-${key}`;
    return (
      <motion.section
        key={key}
        aria-labelledby={headingId}
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.05 + sIndex * 0.04 }}
        data-testid={`todo-section-${key}`}
      >
        <div className={`mb-2 flex min-h-8 items-center gap-2 px-1 ${accent}`}>
          <Icon className="size-4 wall-portrait:size-5" aria-hidden="true" />
          <h2 id={headingId} className="text-kiosk-label wall-portrait:text-lg">{LABEL[key]}</h2>
          <span className="text-xs tabular-nums opacity-70 wall-portrait:text-base" data-testid="todo-section-count">{shown[key]}</span>
          {key === "completed" && completedCount > 0 && (
            <ConfirmDestructive
              title={t("deleteCompletedTitle")}
              description={t("deleteCompletedMessage", { count: completedCount })}
              onConfirm={() => void handleDeleteCompleted()}
            >
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto min-h-11 gap-2 text-muted-foreground hover:text-destructive wall-portrait:text-base"
                disabled={deletingCompleted}
              >
                <Trash2 className="size-4" aria-hidden="true" />
                {t("deleteCompletedButton", { count: completedCount })}
              </Button>
            </ConfirmDestructive>
          )}
        </div>
        <Card className="overflow-hidden p-0">
          <ul className="divide-y divide-border/40">
            {tasks.map((task) => (
              <TodoRow key={task.id} task={task} itemIndex={index++} RECURRENCE_LABELS={RECURRENCE_LABELS} {...rowProps} />
            ))}
          </ul>
        </Card>
      </motion.section>
    );
  };

  const nowKeys: SectionKey[] = ["overdue", "recurring", "today"];
  const laterKeys: SectionKey[] = ["upcoming", "completed"];
  const hasNow = nowKeys.some((k) => sections[k].length > 0);
  const hasLater = laterKeys.some((k) => sections[k].length > 0);

  return (
    <AnimatePresence mode="popLayout">
      <div className="flex flex-col gap-4 wall-portrait:grid wall-portrait:grid-cols-2 wall-portrait:items-start wall-portrait:gap-6" data-testid="todo-columns">
        {hasNow && (
          <div className="flex flex-col gap-4" data-testid="todo-column-now">
            <h2 className="hidden font-display text-3xl font-light wall-portrait:block">{t("columnNow")}</h2>
            {nowKeys.map(renderSection)}
          </div>
        )}
        {hasLater && (
          <div className="flex flex-col gap-4" data-testid="todo-column-later">
            <h2 className="hidden font-display text-3xl font-light wall-portrait:block">{t("columnLater")}</h2>
            {laterKeys.map((k, i) => renderSection(k, i + 3))}
          </div>
        )}
      </div>
    </AnimatePresence>
  );
}
