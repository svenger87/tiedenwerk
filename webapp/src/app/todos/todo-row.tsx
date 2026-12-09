"use client";

import { motion } from "framer-motion";
import { CheckCircle2, Circle, Calendar as CalendarIcon, Repeat, Repeat2, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import type { useTodoHistory } from "@/hooks/use-todo-history";
import { isRecurringTaskDue, recurrenceWeekdays } from "@/lib/todo-recurrence";
import { TurnStrip } from "@/components/todo-turn-fields";
import { currentDay, isScheduled, isTurnOpen, recentDays } from "@/lib/todo-turns";
import { dueLabel, isDoneToday } from "@/lib/todo-due";
import { personText, personTint } from "@/lib/person-color";
import type { Person, Todo } from "@/types/database";
import { formatDay } from "@/lib/format-day";
import { pressable } from "@/lib/pressable";
import { dateOfDayKey, type Priority, type RecurrenceType } from "./todo-options";

export type TodoRowProps = {
  task: Todo;
  /** The row's place in the whole list, for its entrance delay. */
  itemIndex: number;
  /** The moment the list was drawn: what "due" is measured against. */
  now: Date;
  people: Person[] | undefined;
  todayKey: string;
  timeZone: string | undefined;
  todoHistory: ReturnType<typeof useTodoHistory>["data"];
  getPersonById: (id: string | null) => Person | undefined;
  personOf: (task: Todo) => string | null;
  /** The day the task is next due (lib/todo-due.ts), or null. */
  dueKeyOf: (todo: Todo) => string | null;
  handleToggleTask: (task: Todo) => void;
  openEditDialog: (todo: Todo) => void;
  /** This row's tick is being saved: only its own button waits. */
  isPending: (id: string) => boolean;
  RECURRENCE_LABELS: Record<RecurrenceType, string>;
  weekdaysLabel: (days: readonly number[]) => string;
};

const EDGE: Record<Priority, string> = {
  high: "border-l-priority-high",
  medium: "border-l-priority-medium",
  low: "border-l-priority-low",
};

/**
 * One task in the list: its tick, then what it is, who and when. A tap on
 * the text opens the task's sheet, which is where it is deleted. One colour
 * edge, the priority's; the title has the whole line and wraps.
 */
export function TodoRow({
  task,
  itemIndex,
  now,
  people,
  todayKey,
  timeZone,
  todoHistory,
  getPersonById,
  personOf,
  dueKeyOf,
  handleToggleTask,
  openEditDialog,
  isPending,
  RECURRENCE_LABELS,
  weekdaysLabel,
}: TodoRowProps) {
  const t = useTranslations("todos");
  const intlLocale = useIntlLocale();
  const person = getPersonById(personOf(task));
  const strip = recentDays(task, todayKey, todoHistory?.get(task.id));
  const turnDone = isScheduled(task) && currentDay(task, todayKey) !== null && !isTurnOpen(task, todayKey);
  const doneToday = isDoneToday(task, now, todayKey, timeZone);
  const checked = task.completed || turnDone || doneToday;
  const dueKey = dueKeyOf(task);
  const due = checked ? null : dueLabel(task, dueKey, todayKey);
  const isRecurring = task.recurrence && task.recurrence !== "once";
  const isDue = isRecurringTaskDue(task, now, timeZone);
  // Plain repeating, not come round yet: a tick counts as done, and its
  // points come once per repeat (migrations/117_todo_plain_tick.sql).
  const notDue = Boolean(isRecurring) && !isScheduled(task) && !isDue;
  const priority = (task.priority as Priority) || "medium";
  const pending = isPending(task.id);
  const pickedDays = recurrenceWeekdays(task.recurrence);
  const repeatLabel = !isRecurring ? null : pickedDays ? weekdaysLabel(pickedDays) : RECURRENCE_LABELS[task.recurrence as RecurrenceType];
  const doer = task.last_completed_by ? getPersonById(task.last_completed_by) : person;
  const rotation = task.rotation_person_ids ?? [];
  const turnsNames = rotation.map((id) => getPersonById(id)?.name).filter(Boolean).join(", ");

  const dueText = (() => {
    if (!due) return null;
    switch (due.kind) {
      case "overdue": return { label: t("overdueByDays", { count: due.days }), tone: "text-destructive" };
      case "today": return { label: t("dueToday"), tone: "text-month-primary font-medium" };
      case "tomorrow": return { label: t("dueTomorrow"), tone: "text-muted-foreground" };
      case "inDays": return { label: t("dueInDays", { count: due.days }), tone: "text-muted-foreground" };
      default: return { label: formatDay(dateOfDayKey(dueKey)!, intlLocale, "dayMonth"), tone: "text-muted-foreground" };
    }
  })();

  return (
    <motion.li
      layout
      initial={{ opacity: 0, x: -20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 20, scale: 0.95 }}
      transition={{ delay: Math.min(itemIndex, 20) * 0.02 }}
      data-testid="todo-row"
      data-done={checked ? "" : undefined}
      className={`flex items-start gap-2 border-l-[3px] py-2 pl-1 pr-3 transition-colors hover:bg-white/5 wall-portrait:gap-4 wall-portrait:py-4 ${
        checked ? "border-l-transparent" : EDGE[priority]
      }`}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={() => handleToggleTask(task)}
            className="grid size-11 shrink-0 place-items-center rounded-full wall-portrait:size-16"
            disabled={pending}
            aria-busy={pending || undefined}
            aria-label={checked ? t("toggleAriaIncomplete", { title: task.title }) : t("toggleAriaComplete", { title: task.title })}
          >
            {pending ? (
              <Loader2 className="size-6 animate-spin text-muted-foreground wall-portrait:size-10" aria-hidden="true" />
            ) : checked ? (
              <CheckCircle2 className="size-6 text-success wall-portrait:size-10" aria-hidden="true" />
            ) : isRecurring ? (
              <Repeat className={`size-6 ${isDue ? "text-month-primary" : "text-muted-foreground"} hover:text-foreground transition-colors wall-portrait:size-10`} aria-hidden="true" />
            ) : (
              <Circle className="size-6 text-muted-foreground hover:text-foreground transition-colors wall-portrait:size-10" aria-hidden="true" />
            )}
          </button>
        </TooltipTrigger>
        <TooltipContent>
          {turnDone ? t("toggleTooltipUndo") : doneToday ? t("toggleTooltipDoneToday") : notDue ? t("toggleTooltipNotDue") : isRecurring ? t("toggleTooltipRecurring") : t("toggleTooltip")}
        </TooltipContent>
      </Tooltip>

      <div className="min-w-0 flex-1 cursor-pointer py-1.5" {...pressable(() => openEditDialog(task))}>
        <p
          className={`flex min-w-0 items-start gap-2 font-medium leading-snug wall-portrait:text-2xl ${
            task.completed ? "text-muted-foreground line-through" : ""
          }`}
        >
          {task.icon && <span className="shrink-0 text-xl leading-snug wall-portrait:text-3xl" aria-hidden="true">{task.icon}</span>}
          <span className="line-clamp-2 min-w-0 break-words">{task.title}</span>
          {priority === "high" && !checked && <span className="sr-only">{t("highPriorityTooltip")}</span>}
        </p>
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground wall-portrait:mt-2 wall-portrait:text-lg">
          {(doneToday || turnDone) && task.last_completed && (
            <span className="font-medium text-success" data-testid="todo-done-today">
              {doneToday
                ? doer ? t("doneTodayBy", { name: doer.name }) : t("doneToday")
                : t("dayDone")}
            </span>
          )}
          {person && !(doneToday && doer?.id === person.id) && (
            <span
              className="inline-flex items-center rounded-full px-2 py-0.5 font-medium"
              style={{ backgroundColor: personTint(person.color), color: personText(person.color) }}
            >
              {person.name}
            </span>
          )}
          {dueText && (
            <span className={`inline-flex items-center gap-1 ${dueText.tone}`}>
              <CalendarIcon className="size-3 wall-portrait:size-4" aria-hidden="true" />
              {dueText.label}
            </span>
          )}
          {repeatLabel && (
            <span className="inline-flex items-center gap-1">
              <Repeat className="size-3 wall-portrait:size-4" aria-hidden="true" />
              {repeatLabel}
            </span>
          )}
          {rotation.length > 1 && (
            <span className="inline-flex items-center gap-0.5" title={t("turnsBetween", { names: turnsNames })}>
              <Repeat2 className="size-3 wall-portrait:size-4" aria-hidden="true" />
              {rotation.map((id) => (
                <span key={id} className="size-2 rounded-full wall-portrait:size-3" style={{ backgroundColor: getPersonById(id)?.color }} />
              ))}
              <span className="sr-only">{t("turnsBetween", { names: turnsNames })}</span>
            </span>
          )}
          <TurnStrip days={strip} people={people ?? []} />
          {task.points > 0 && <span className="text-primary">⭐ {task.points}</span>}
          {isRecurring && task.last_completed && !doneToday && !turnDone && (
            <span>
              {(() => {
                const date = formatDay(new Date(task.last_completed), intlLocale, "dayMonth", timeZone);
                const by = task.last_completed_by ? getPersonById(task.last_completed_by)?.name : undefined;
                return by ? t("lastDoneBy", { date, name: by }) : t("lastDone", { date });
              })()}
            </span>
          )}
        </div>
      </div>
    </motion.li>
  );
}
