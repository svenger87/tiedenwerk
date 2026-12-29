import type { RecurringFields } from "@/lib/todo-recurrence";
import type { Birthday, Person } from "@/types/database";

/**
 * What the navigation needs to know about the family's data: which entries
 * have something behind them, and the numbers on them. One small answer
 * (GET /api/nav-summary) instead of thirteen whole lists on every page.
 *
 * A count is null when it could not be read: not known, which is not none.
 */
export interface NavSummary {
  subjects: number | null;
  schedules: number | null;
  /** Creatures that are switched on. */
  creatures: number | null;
  tickers: number | null;
  vehicles: number | null;
  mediaPlayers: number | null;
  pocketMoneyAccounts: number | null;
  /** Spend requests waiting on a parent. */
  pendingWithdrawals: number | null;
  /** Rewards asked for with task points, waiting on a parent. */
  pendingRedemptions: number | null;
  /** One-off tasks that are not done. */
  openTasks: number | null;
  /** Repeating tasks, as rows: whether one is due depends on the day, and the day changes on an open screen. */
  repeatingTasks: RecurringFields[];
  /** For "birthdays today", which depends on the day too. */
  birthdays: Pick<Birthday, "id" | "name" | "date" | "person_id" | "year_known">[];
  members: Pick<Person, "id" | "name" | "birth_date">[];
}

/** Every column the rule for a repeating task reads; the type keeps it complete. */
const TASK_FIELDS: Record<keyof RecurringFields, true> = {
  completed: true,
  recurrence: true,
  last_completed: true,
  created_at: true,
  due_date: true,
  person_id: true,
  rotation_person_ids: true,
  track_completion: true,
  schedule_start_day: true,
  schedule_anchor_day: true,
  rotation_offset: true,
  carry_day: true,
  tracking_started_day: true,
  last_completed_day: true,
};
export const TASK_COLUMNS = Object.keys(TASK_FIELDS).join(",");

/** The tables it is read from. A change to one of them reads it again (hooks/use-realtime.ts). */
export const NAV_SUMMARY_TABLES: ReadonlySet<string> = new Set([
  "subjects",
  "schedules",
  "creatures",
  "tickers",
  "vehicles",
  "media_players",
  "pocket_money_accounts",
  "pocket_money_withdrawal_requests",
  "point_redemptions",
  "todos",
  "birthdays",
  "people",
]);

export const navSummaryKey = (familyId: string | undefined) => ["nav-summary", familyId ?? ""] as const;
