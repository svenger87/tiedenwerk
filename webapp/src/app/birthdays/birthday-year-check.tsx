"use client";

import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { TYPE } from "@/components/type-scale";
import { useUpdateBirthday } from "@/hooks";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { formatDay } from "@/lib/format-day";
import { calendarDayOf, parseBirthdayDate, yearlessBirthdayDate } from "@/lib/birthday";
import type { Birthday } from "@/types/database";

/**
 * Asks once about the birthdays whose year may only be the year they were
 * entered in (lib/birthday-list.ts unsureYears). Until answered they show no
 * age anywhere; an answer takes the row off this card for good.
 */
export function BirthdayYearCheck({ birthdays }: { birthdays: Birthday[] }) {
  const t = useTranslations("birthdays.yearCheck");
  const intlLocale = useIntlLocale();
  const update = useUpdateBirthday();
  if (birthdays.length === 0) return null;

  const answer = async (rows: Birthday[], right: boolean) => {
    try {
      for (const row of rows) {
        const { m, d } = calendarDayOf(row.date);
        await update.mutateAsync(right ? { id: row.id, year_known: true } : { id: row.id, date: yearlessBirthdayDate(m, d) });
      }
    } catch {
      toast.error(t("failed"));
    }
  };

  return (
    <Card className="p-4" data-testid="birthday-year-check">
      <h2 className={TYPE.section}>{t("title")}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{t("text")}</p>
      <ul className="mt-3 divide-y divide-border">
        {birthdays.map((row) => {
          const year = row.date.slice(0, 4);
          return (
            <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2" data-testid="birthday-year-check-row">
              <span className="min-w-40 flex-1">
                <span className="block break-words font-medium">{row.name}</span>
                <span className="text-sm text-muted-foreground">{formatDay(parseBirthdayDate(row.date), intlLocale, "dayMonthLong")}</span>
              </span>
              <span className="flex flex-wrap gap-2">
                <Button variant="outline" className="min-h-11" disabled={update.isPending} aria-label={t("rightFor", { name: row.name, year })} onClick={() => void answer([row], true)}>
                  {t("right", { year })}
                </Button>
                <Button variant="outline" className="min-h-11" disabled={update.isPending} aria-label={t("unknownFor", { name: row.name })} onClick={() => void answer([row], false)}>
                  {t("unknown")}
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
      {birthdays.length > 1 && (
        <Button className="mt-2 min-h-11" disabled={update.isPending} onClick={() => void answer(birthdays, false)} data-testid="birthday-year-check-all">
          {t("allUnknown")}
        </Button>
      )}
    </Card>
  );
}
