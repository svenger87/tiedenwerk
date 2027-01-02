/*
  The family's birthdays as the screens show them: the birthdays page, the
  calendar and the Home birthday card.

  Two sources, one list. A birthday someone entered (the `birthdays` table)
  and a family member's birth date (Settings → Familienmitglieder,
  `people.birth_date`), read live: nothing is copied, so there is nothing to
  keep in step. When both name the same birthday the member wins and the
  entered one is folded into it -- its gift ideas hang on that row.

  Members' birth dates stay on these screens. The reminder job, the
  Integration API and the assistant tools read the `birthdays` table only:
  a member's birthday starts no new push, and a date of birth does not go
  out on a third-party token (api/integration/v1/people says why).
*/
import type { Birthday, Person } from "@/types/database";
import {
  UNKNOWN_BIRTH_YEAR,
  birthdayInYear,
  getNextBirthday,
  getUpcomingAge,
  hasBirthYear,
  isLeapYear,
  NO_REMINDER,
  parseBirthdayDate,
  yearlessBirthdayDate,
} from "@/lib/birthday";

export interface BirthdayEntry {
  /** `birthday:<id>` for an entered birthday, `person:<id>` for a member's. */
  key: string;
  source: "manual" | "member";
  name: string;
  /** The birth date as stored (a yearless one in UNKNOWN_BIRTH_YEAR). */
  born: Date;
  yearKnown: boolean;
  /** The day it is celebrated next, today included: 29 February on 1 March in other years. */
  next: Date;
  daysUntil: number;
  /** The age on `next`; null without a birth year. */
  turns: number | null;
  /** The linked member's colour, or the member's own. */
  color: string | null;
  imageUrl: string | null;
  /** The member, or the member an entered birthday is linked to. */
  person: Person | null;
  /** The entered row: its own, or for a member the one folded into it. */
  birthday: Birthday | null;
}

/**
 * The `birthdays` row that holds a family member's gift ideas, created when
 * the first idea is added to a member who has no entry of their own. Gift
 * ideas hang on a birthday row, and a member's date is read from Settings,
 * not copied; so the row is linked to the member (which folds it into the
 * member, as any entry for them is) and carries only what the fold needs:
 *
 * - the day and month, without the year: the Integration API and the
 *   assistant read `birthdays`, and a member's date of birth does not go out
 *   on a third-party token (api/integration/v1/people says why);
 * - no reminder (NO_REMINDER): it starts no push. The member's sheet shows
 *   it and offers to change it, like any entry folded into a member.
 */
export function memberGiftRow(member: Pick<Person, "id" | "name" | "birth_date">): {
  name: string; date: string; person_id: string; notify_days_before: number;
} | null {
  if (!member.birth_date) return null;
  const born = parseBirthdayDate(member.birth_date);
  return {
    name: member.name,
    date: yearlessBirthdayDate(born.getMonth() + 1, born.getDate()),
    person_id: member.id,
    notify_days_before: NO_REMINDER,
  };
}

/** Prefix of a birthday's id in the calendar's event lists: `bday:<entry key>@<year>`. */
export const BIRTHDAY_EVENT_PREFIX = "bday:";

/** A birthday's id in the calendar, one per year it falls in. */
export function birthdayEventId(key: string, year: number): string {
  return `${BIRTHDAY_EVENT_PREFIX}${key}@${year}`;
}

/** The entry key (`birthday:<id>` / `person:<id>`) behind a calendar id, or null for any other event. */
export function birthdayKeyOfEvent(id: string): string | null {
  if (!id.startsWith(BIRTHDAY_EVENT_PREFIX)) return null;
  const rest = id.slice(BIRTHDAY_EVENT_PREFIX.length);
  const at = rest.lastIndexOf("@");
  return at > 0 ? rest.slice(0, at) : rest;
}

const normName = (s: string) => s.trim().toLocaleLowerCase();
const monthDay = (d: Date) => `${d.getMonth() + 1}-${d.getDate()}`;

const DAY_MS = 86_400_000;
const utcDay = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());

/**
 * Whether the stored year is a real birth year, even one `hasBirthYear`
 * won't vouch for an age from (a birth this year). Only a yearless birthday
 * (UNKNOWN_BIRTH_YEAR) has none.
 */
const hasRealYear = (born: Date) => born.getFullYear() !== UNKNOWN_BIRTH_YEAR;

function entry(
  base: Pick<BirthdayEntry, "key" | "source" | "name" | "color" | "imageUrl" | "person" | "birthday">,
  stored: string,
  yearKnownColumn: boolean | null | undefined,
  today: Date,
): BirthdayEntry {
  const born = parseBirthdayDate(stored);
  const yearKnown = hasBirthYear(born, today, yearKnownColumn);
  // A baby born today (or, typed in, later this year) has its first birthday
  // a year after the birth: the day of birth is no birthday.
  const from = hasRealYear(born) && utcDay(born) >= utcDay(today) ? new Date(born.getFullYear(), born.getMonth(), born.getDate() + 1) : today;
  const next = getNextBirthday(born, from);
  return {
    ...base,
    born,
    yearKnown,
    next,
    daysUntil: Math.round((utcDay(next) - utcDay(today)) / DAY_MS),
    turns: yearKnown ? getUpcomingAge(born, from) : null,
  };
}

/**
 * Whether an entered birthday is a member's own: the same day and month, and
 * either linked to that member or under the same name. Under the same name
 * two different known years are two people (twins of another year); a missing
 * year on either side fits.
 */
function isMembersOwn(row: Birthday, member: Person, memberBorn: Date, rowBorn: Date, today: Date): boolean {
  if (monthDay(rowBorn) !== monthDay(memberBorn)) return false;
  if (row.person_id === member.id) return true;
  if (normName(row.name) !== normName(member.name)) return false;
  const bothYears = hasBirthYear(rowBorn, today, row.year_known) && hasBirthYear(memberBorn, today);
  return !bothYears || rowBorn.getFullYear() === memberBorn.getFullYear();
}

/**
 * Every birthday, the next first, from `today` (the family's day). Ties go
 * by name, so the order does not change between renders.
 */
export function birthdayEntries(
  birthdays: readonly Birthday[] | null | undefined,
  people: readonly Person[] | null | undefined,
  today: Date,
): BirthdayEntry[] {
  const rows = (birthdays ?? []).filter((b) => b.date && !b.deleted_at);
  const peopleById = new Map((people ?? []).map((p) => [p.id, p]));
  const folded = new Set<string>();
  const out: BirthdayEntry[] = [];

  for (const member of people ?? []) {
    if (!member.birth_date || member.deleted_at) continue;
    const memberBorn = parseBirthdayDate(member.birth_date);
    const own = rows.find((r) => !folded.has(r.id) && isMembersOwn(r, member, memberBorn, parseBirthdayDate(r.date), today)) ?? null;
    if (own) folded.add(own.id);
    out.push(entry({
      key: `person:${member.id}`,
      source: "member",
      name: member.name,
      color: member.color ?? null,
      // The entry's own photo first: it is the one its form changes.
      imageUrl: own?.image_url || member.avatar_url || null,
      person: member,
      birthday: own,
    }, member.birth_date, undefined, today));
  }

  for (const row of rows) {
    if (folded.has(row.id)) continue;
    const linked = row.person_id ? peopleById.get(row.person_id) ?? null : null;
    out.push(entry({
      key: `birthday:${row.id}`,
      source: "manual",
      name: row.name,
      color: linked?.color ?? null,
      imageUrl: row.image_url ?? null,
      person: linked,
      birthday: row,
    }, row.date, row.year_known, today));
  }

  return out.sort((a, b) => a.daysUntil - b.daysUntil || a.name.localeCompare(b.name));
}

export type SectionId = "soon" | "month" | "later";

/**
 * Today and tomorrow, the next 30 days, and later: each birthday once, in
 * date order.
 */
export function birthdaySections(entries: readonly BirthdayEntry[]): { id: SectionId; entries: BirthdayEntry[] }[] {
  const sections: { id: SectionId; entries: BirthdayEntry[] }[] = [
    { id: "soon", entries: entries.filter((e) => e.daysUntil <= 1) },
    { id: "month", entries: entries.filter((e) => e.daysUntil > 1 && e.daysUntil <= 30) },
    { id: "later", entries: entries.filter((e) => e.daysUntil > 30) },
  ];
  return sections.filter((s) => s.entries.length > 0);
}

/** "Later", by the month it next falls in -- next December after January. */
export function laterByMonth(entries: readonly BirthdayEntry[]): { year: number; month: number; entries: BirthdayEntry[] }[] {
  const groups: { year: number; month: number; entries: BirthdayEntry[] }[] = [];
  for (const e of entries) {
    const year = e.next.getFullYear();
    const month = e.next.getMonth() + 1;
    const last = groups[groups.length - 1];
    if (last && last.year === year && last.month === month) last.entries.push(e);
    else groups.push({ year, month, entries: [e] });
  }
  return groups;
}

/** "Heute", "Morgen" or "in N Tagen": the `birthdays.*` message and its count. */
export function whenOf(daysUntil: number): { key: "whenToday" | "whenTomorrow" | "whenInDays"; count: number } {
  if (daysUntil === 0) return { key: "whenToday", count: 0 };
  if (daysUntil === 1) return { key: "whenTomorrow", count: 1 };
  return { key: "whenInDays", count: daysUntil };
}

/** "wird heute 10" on the day, "wird 10" before it, nothing without a year. */
export function turnsKey(e: Pick<BirthdayEntry, "turns" | "daysUntil">): "turnsToday" | "turns" | null {
  if (e.turns === null) return null;
  return e.daysUntil === 0 ? "turnsToday" : "turns";
}

export interface BirthdayFormInput {
  name: string;
  day: string;
  month: string;
  year: string;
  yearUnknown: boolean;
}

export type BirthdayFormError =
  | "nameMissing"
  | "dayMissing"
  | "dayInvalid"
  | "monthMissing"
  | "yearFormat"
  | "yearFuture"
  | "yearTooEarly";

/** The form's lower bound for a birth year, as the Integration API's. */
export const MIN_FORM_YEAR = 1900;

/**
 * The add/edit form's check, field by field, and the date to store when it
 * passes. A blank year (or "Jahr unbekannt") is stored in
 * UNKNOWN_BIRTH_YEAR, a leap year, so 29 February without a year fits.
 * `thisYear` is the family's: a year after it is a birth in the future,
 * which would turn into "wird 1" a year later.
 */
export function checkBirthdayForm(
  input: BirthdayFormInput,
  thisYear: number,
): { errors: Partial<Record<"name" | "day" | "month" | "year", BirthdayFormError>>; date?: string; maxDays?: number } {
  const errors: Partial<Record<"name" | "day" | "month" | "year", BirthdayFormError>> = {};
  if (!input.name.trim()) errors.name = "nameMissing";

  const yearText = input.yearUnknown ? "" : input.year.trim();
  let year = UNKNOWN_BIRTH_YEAR;
  if (yearText) {
    if (!/^\d{4}$/.test(yearText)) errors.year = "yearFormat";
    else if (Number(yearText) > thisYear) errors.year = "yearFuture";
    else if (Number(yearText) < MIN_FORM_YEAR) errors.year = "yearTooEarly";
    else year = Number(yearText);
  }

  const month = Number(input.month);
  if (!input.month || !(month >= 1 && month <= 12)) errors.month = "monthMissing";

  let maxDays: number | undefined;
  if (!input.day.trim()) errors.day = "dayMissing";
  else {
    const day = Number(input.day);
    if (!Number.isInteger(day) || day < 1 || day > 31) errors.day = "dayInvalid";
    else if (!errors.month) {
      // An unchecked year still decides 29 February: 2001 has none.
      const y = errors.year ? UNKNOWN_BIRTH_YEAR : year;
      maxDays = month === 2 ? (isLeapYear(y) ? 29 : 28) : new Date(Date.UTC(2000, month, 0)).getUTCDate();
      if (day > maxDays) errors.day = "dayInvalid";
    }
  }

  if (Object.keys(errors).length > 0) return maxDays && errors.day === "dayInvalid" ? { errors, maxDays } : { errors };
  const pad = (v: number) => String(v).padStart(2, "0");
  return { errors, date: `${year}-${pad(month)}-${pad(Number(input.day))}` };
}

/**
 * Every day a birthday falls on between `from` and `to` (local days,
 * inclusive), for the calendar: the year's own day for each year in the
 * range, 29 February on 1 March in years without one, and nothing before
 * the birth itself (the day of birth included). `turns` is the age that
 * day, null without a year.
 */
export function birthdayOccurrences(
  entries: readonly BirthdayEntry[],
  from: Date,
  to: Date,
): { entry: BirthdayEntry; date: Date; turns: number | null }[] {
  const lo = new Date(from.getFullYear(), from.getMonth(), from.getDate()).getTime();
  const hi = new Date(to.getFullYear(), to.getMonth(), to.getDate()).getTime();
  const out: { entry: BirthdayEntry; date: Date; turns: number | null }[] = [];
  for (const entry of entries) {
    for (let year = from.getFullYear(); year <= to.getFullYear(); year++) {
      const day = birthdayInYear(year, entry.born.getMonth() + 1, entry.born.getDate());
      const date = new Date(day.y, day.m - 1, day.d);
      if (date.getTime() < lo || date.getTime() > hi) continue;
      const age = year - entry.born.getFullYear();
      // Nothing on or before the day of birth, a birth this year included
      // (which has no age to show, but a real year).
      if (hasRealYear(entry.born) && age <= 0) continue;
      out.push({ entry, date, turns: entry.yearKnown && age > 0 ? age : null });
    }
  }
  return out.sort((a, b) => a.date.getTime() - b.date.getTime() || a.entry.name.localeCompare(b.entry.name));
}

/**
 * Birthdays to ask the family about: entered without a year before migration
 * 102, which stored the year of entry, or a baby really born that year.
 * Migration 168 marks them (`year_known` false with a year other than
 * UNKNOWN_BIRTH_YEAR). A date that was still ahead when it was entered cannot
 * be a birth, so there is nothing to ask; it just shows no age.
 */
export function unsureYears(birthdays: readonly Birthday[] | null | undefined): Birthday[] {
  return (birthdays ?? []).filter((b) =>
    b.year_known === false
    && Number(b.date.slice(0, 4)) !== UNKNOWN_BIRTH_YEAR
    && (!b.created_at || b.date.slice(0, 10) <= b.created_at.slice(0, 10)));
}
