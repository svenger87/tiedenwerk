/**
 * The Taschengeld page's rules, worked out here so they are tested without a
 * browser (e2e/pocket-money-redesign.spec.ts): which child a link opens,
 * today's interest by the family's day, how long a parent's booking can be
 * undone, the guard against a double tap asking twice, and how a booking
 * reads in the history.
 */

/** The address of one child's tab: Home's cards link here, so the tapped child opens, not the first. */
export function pocketMoneyHref(personId: string): string {
  return `/pocket-money?child=${encodeURIComponent(personId)}`;
}

/** The tab picked on the page, else the child the address asks for, else the first. */
export function pickAccount<A extends { id: string; person_id: string }>(
  accounts: readonly A[],
  activeId: string | null,
  wantedChild: string | null,
): A | undefined {
  return (
    accounts.find((a) => a.id === activeId) ??
    (wantedChild ? accounts.find((a) => a.person_id === wantedChild) : undefined) ??
    accounts[0]
  );
}

/** `YYYY-MM-DD` of an instant in a time zone (the screen's own when none is given). */
function dayKey(at: Date, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", timeZone ? { timeZone } : {}).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-CA").format(at);
  }
}

/**
 * The interest booked today, for "+ 0,02 € heute": today by the family's
 * calendar. It was the UTC date, so between midnight and one o'clock in
 * Berlin yesterday's interest still counted as today's.
 */
export function todayInterestCents(
  transactions: readonly { created_at: string; amount_cents: number; type: string }[],
  now: Date,
  timeZone?: string,
): number {
  const today = dayKey(now, timeZone);
  return transactions
    .filter((tx) => tx.type === "interest" && dayKey(new Date(tx.created_at), timeZone) === today)
    .reduce((sum, tx) => sum + tx.amount_cents, 0);
}

/** How long the toast after a parent's booking offers "Rückgängig". */
export const UNDO_WINDOW_MS = 10_000;
/** What the server adds for a tap made at 9.9 s to arrive; never more. */
export const UNDO_GRACE_MS = 5_000;

function ageMs(createdAt: string, now: Date): number | null {
  const at = new Date(createdAt).getTime();
  return Number.isFinite(at) ? now.getTime() - at : null;
}

/** The screen's rule: the undo is offered for 10 s after the booking. */
export function canStillUndo(createdAt: string, now: Date): boolean {
  const age = ageMs(createdAt, now);
  return age !== null && age <= UNDO_WINDOW_MS;
}

/**
 * The server's rule: the window and a little grace for the network. After
 * that a mistake is fixed with a counter-booking, which shows in the
 * history. A booking stamped slightly ahead of this clock (the database's
 * clock and the app's) is still within it.
 */
export function undoAllowedOnServer(createdAt: string, now: Date): boolean {
  const age = ageMs(createdAt, now);
  return age !== null && age <= UNDO_WINDOW_MS + UNDO_GRACE_MS;
}

/**
 * One call per key at a time: a second tap on "Das kannst du dir kaufen!"
 * while the first request is on its way is dropped (it made two identical
 * requests, and two approvals would have booked the money twice). `run`
 * answers null when the key is busy. The server refuses a second waiting
 * request for the same goal as well; this keeps the tap from getting there.
 */
export function createInFlightGuard() {
  const busy = new Set<string>();
  return {
    busy: (key: string) => busy.has(key),
    run<T>(key: string, fn: () => Promise<T>): Promise<T> | null {
      if (busy.has(key)) return null;
      busy.add(key);
      return fn().finally(() => busy.delete(key));
    },
  };
}

/** The goals a request is waiting for: their card says "Angefragt" instead of offering to ask again. */
export function requestedGoalIds(
  requests: readonly { related_goal_id: string | null; status: string }[],
): Set<string> {
  return new Set(
    requests
      .filter((r) => r.status === "pending" && r.related_goal_id)
      .map((r) => r.related_goal_id as string),
  );
}

/** A refused decision, in words a parent can act on. */
export function moneyDecideErrorKey(
  code: string,
): "requestAnsweredMeanwhile" | "moneyDecideNotEnough" | "moneyDecideGoalClosed" | "decidePinRefused" | "decideFailed" {
  switch (code) {
    // A second request for a goal that is already bought (decideWithdrawalOnce).
    case "goal_closed":
      return "moneyDecideGoalClosed";
    case "already_decided":
    case "not found":
    case "not_found":
      return "requestAnsweredMeanwhile";
    case "insufficient_funds":
    case "insufficient_funds_at_decide_time":
      return "moneyDecideNotEnough";
    case "pin_required":
    case "pin_wrong":
    case "rate_limited":
      return "decidePinRefused";
    default:
      return "decideFailed";
  }
}

const TX_TYPE_KEYS = {
  allowance: "txTypeAllowance",
  manual_deposit: "txTypeDeposit",
  interest: "txTypeInterest",
  withdrawal: "txTypeWithdrawal",
  adjustment: "txTypeAdjustment",
} as const;

/** The message key of a booking's kind ("Taschengeld", "Zinsen", ...). */
export function txTypeKey(type: string): (typeof TX_TYPE_KEYS)[keyof typeof TX_TYPE_KEYS] {
  return TX_TYPE_KEYS[type as keyof typeof TX_TYPE_KEYS] ?? "txTypeAdjustment";
}

export type HistoryLabel = { note: string } | { key: (typeof TX_TYPE_KEYS)[keyof typeof TX_TYPE_KEYS] };

/** A booking as a passbook line: what it was for ("Geburtstag Oma"), else its kind, and the signed amount. */
export function historyEntry(tx: { type: string; amount_cents: number; note: string | null }): {
  label: HistoryLabel;
  cents: number;
} {
  const note = tx.note?.trim();
  if (note) return { label: { note }, cents: tx.amount_cents };
  return { label: { key: txTypeKey(tx.type) }, cents: tx.amount_cents };
}
