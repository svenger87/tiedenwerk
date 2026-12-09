"use client";

import { Gift, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import { PersonAvatar } from "@/components/person-avatar";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { formatDay } from "@/lib/format-day";
import { turnsKey, whenOf, type BirthdayEntry } from "@/lib/birthday-list";

/**
 * One birthday in the list, the same for every section: who, the day it is
 * celebrated on, "wird 44", the gift ideas there are, and when. The whole row
 * opens its sheet -- no pencil and trash of its own, so a long name has the
 * line to itself and wraps instead of being cut.
 */
export function BirthdayRow({
  entry,
  ideas,
  large = false,
  onOpen,
}: {
  entry: BirthdayEntry;
  /** Gift ideas saved for it ("3 Ideen"), 0 for none. */
  ideas: number;
  /** "Heute & morgen": bigger, and bigger again on the wall. */
  large?: boolean;
  onOpen: (entry: BirthdayEntry) => void;
}) {
  const t = useTranslations("birthdays");
  const intlLocale = useIntlLocale();
  const when = whenOf(entry.daysUntil);
  const turns = turnsKey(entry);
  const today = entry.daysUntil === 0;
  const soon = entry.daysUntil > 0 && entry.daysUntil <= 7;
  const color = entry.color ?? "hsl(var(--primary))";

  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(entry)}
        data-birthday-row={entry.key}
        data-month={entry.next.getMonth()}
        className={`flex w-full scroll-mt-24 items-center gap-3 px-3 py-3 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:gap-4 sm:px-4 ${
          large ? "min-h-[4.5rem] wall-portrait:min-h-28 wall-portrait:gap-6 wall-portrait:px-6" : "min-h-16 wall-portrait:min-h-24 wall-portrait:gap-5 wall-portrait:px-5"
        } ${today ? "bg-primary/5" : ""}`}
      >
        {/* The name is right beside it: the picture adds nothing to read out. */}
        <span aria-hidden="true" className="contents">
          <PersonAvatar
            name={entry.name}
            color={color}
            avatarUrl={entry.imageUrl}
            size={large ? 48 : 40}
            className={large ? "wall-portrait:!size-20 wall-portrait:!text-3xl" : "wall-portrait:!size-14 wall-portrait:!text-2xl"}
          />
        </span>
        <div className="min-w-0 flex-1">
          <p
            className={`break-words font-medium leading-snug ${
              large ? "text-lg wall-portrait:text-4xl" : "text-base wall-portrait:text-2xl"
            }`}
          >
            {entry.name}
          </p>
          <div className="mt-0.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <p className={`flex flex-wrap items-center gap-x-1.5 text-muted-foreground ${large ? "text-sm wall-portrait:text-2xl" : "text-sm wall-portrait:text-xl"}`}>
              <span className="tabular-nums">{formatDay(entry.next, intlLocale, "dayMonth")}</span>
              {turns && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className={today ? "font-medium text-foreground" : undefined}>{t(turns, { age: entry.turns ?? 0 })}</span>
                </>
              )}
              {entry.source === "member" && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1">
                    <Users className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    {t("memberBadge")}
                  </span>
                </>
              )}
              {/* Gift ideas are not the wall's business: on the wall neither the hint nor its dot. */}
              {ideas > 0 && (
                <span className="inline-flex items-center gap-1.5 wall-portrait:hidden">
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1">
                    <Gift className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    {t("ideasCount", { count: ideas })}
                  </span>
                </span>
              )}
            </p>
            <span
              className={`ml-auto shrink-0 rounded-full px-2.5 py-0.5 text-sm font-semibold tabular-nums ${
                large ? "wall-portrait:px-4 wall-portrait:py-1 wall-portrait:text-2xl" : "wall-portrait:px-3 wall-portrait:text-xl"
              } ${today ? "bg-primary text-primary-foreground" : soon ? "bg-warning/15 text-warning" : "bg-muted text-muted-foreground"}`}
            >
              {t(when.key, { count: when.count })}
            </span>
          </div>
        </div>
      </button>
    </li>
  );
}
