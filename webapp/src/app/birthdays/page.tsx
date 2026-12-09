"use client";

import { useCallback, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { toast } from "sonner";
import { Cake, Plus, Upload } from "lucide-react";
import { format } from "date-fns";
import { useTranslations } from "next-intl";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { BirthdayYearRing } from "@/components/birthday-year-ring";
import { BirthdayImportDialog } from "@/components/birthday-import-dialog";
import { PageHeader } from "@/components/page-header";
import { FAB } from "@/components/fab";
import { useToday } from "@/hooks/use-today";
import { useMediaQuery } from "@/hooks/use-fit-to-width";
import { useDateFnsLocale } from "@/hooks/use-intl-locale";
import {
  useBirthdays,
  useCreateBirthday,
  useDeleteBirthday,
  useGiftIdeaCounts,
  usePeople,
  useKeyboardShortcuts,
  useSwipeNavigation,
  queryKeys,
} from "@/hooks";
import { useFamilyStore } from "@/stores/family-store";
import { showUndoToast } from "@/lib/undo-toast";
import { scrollBehavior } from "@/lib/motion";
import { restoreFromBin } from "@/lib/recycle-bin";
import {
  birthdayEntries,
  birthdaySections,
  laterByMonth,
  memberGiftRow,
  turnsKey,
  whenOf,
  type BirthdayEntry,
  type SectionId,
} from "@/lib/birthday-list";
import type { Birthday, Person } from "@/types/database";
import { BirthdayRow } from "./birthday-row";
import { BirthdaySheet } from "./birthday-sheet";
import { BirthdayFormSheet } from "./birthday-form-sheet";

/** Two columns -- the list, the ring beside it -- on a landscape screen from 1024px. */
const SIDE_BY_SIDE = "(min-width: 1024px) and (orientation: landscape)";

const SECTION_TITLE: Record<SectionId, string> = { soon: "sectionSoon", month: "sectionMonth", later: "sectionLater" };

function BirthdaysSkeleton() {
  return (
    <Card className="divide-y divide-border" aria-busy="true">
      {[1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="flex items-center gap-4 p-4">
          <Skeleton className="size-10 rounded-full" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-24" />
          </div>
          <Skeleton className="h-6 w-20 rounded-full" />
        </div>
      ))}
    </Card>
  );
}

/**
 * Geburtstage: every birthday once, in the order they come round, under
 * "Heute & morgen", "In den nächsten 30 Tagen" and "Später"; the year ring
 * beside the list (under its first sections on a phone and on the wall).
 * A row opens the birthday's sheet; add and edit are one form. Family
 * members' birth dates from Settings are in the list too (lib/birthday-list.ts).
 */
export default function BirthdaysPage() {
  useKeyboardShortcuts();
  useSwipeNavigation();

  const t = useTranslations("birthdays");
  const tCommon = useTranslations("common");
  const dateLocale = useDateFnsLocale();
  // The family's today (#700): countdowns, ages and the ring's marker on its
  // calendar, re-rendered at its midnight.
  const todayMs = useToday();
  const sideBySide = useMediaQuery(SIDE_BY_SIDE);
  const familyDay = useMemo(() => new Date(todayMs), [todayMs]);
  const monthNames = useMemo(
    () => Array.from({ length: 12 }, (_, i) => format(new Date(2000, i, 1), "MMMM", { locale: dateLocale })),
    [dateLocale],
  );

  const { data: birthdays, isLoading: loadingBirthdays, error: birthdaysError, refetch: refetchBirthdays } = useBirthdays();
  const { data: people, isLoading: loadingPeople, error: peopleError, refetch: refetchPeople } = usePeople();
  const { data: ideaCounts } = useGiftIdeaCounts();
  const deleteBirthday = useDeleteBirthday();
  const createBirthday = useCreateBirthday();
  const queryClient = useQueryClient();
  const { family } = useFamilyStore();

  const isLoading = loadingBirthdays || loadingPeople;
  const error = birthdaysError || peopleError;
  const ready = !isLoading && !error;

  const entries = useMemo(() => birthdayEntries(birthdays, people, familyDay), [birthdays, people, familyDay]);
  const sections = useMemo(() => birthdaySections(entries), [entries]);
  const within30 = entries.filter((e) => e.daysUntil <= 30).length;

  // The open birthday's sheet. The calendar links here with ?open=<key>.
  const searchParams = useSearchParams();
  const router = useRouter();
  const [openKey, setOpenKey] = useState<string | null>(() => searchParams.get("open"));
  const [sheetOpen, setSheetOpenState] = useState(() => !!searchParams.get("open"));
  // Closed, the link's ?open= goes: a reload or a way back to /birthdays
  // reopened the sheet.
  const setSheetOpen = useCallback((next: boolean) => {
    setSheetOpenState(next);
    if (!next && searchParams.get("open")) router.replace("/birthdays", { scroll: false });
  }, [router, searchParams]);
  const openEntry = entries.find((e) => e.key === openKey) ?? null;
  const openSheet = useCallback((entry: BirthdayEntry) => {
    setOpenKey(entry.key);
    setSheetOpenState(true);
  }, []);

  // The form: mounted afresh for every opening (formRun), so it never
  // carries the last birthday's values into a new one.
  const [form, setForm] = useState<{ open: boolean; editing: Birthday | null; member: Person | null; run: number; back: boolean }>({
    open: false, editing: null, member: null, run: 0, back: false,
  });
  const openNew = () => setForm((f) => ({ open: true, editing: null, member: null, run: f.run + 1, back: false }));
  // An entry folded into a member opens with its reminder and photo only.
  const openEdit = (entry: BirthdayEntry) => {
    if (!entry.birthday) return;
    setSheetOpenState(false);
    const member = entry.source === "member" ? entry.person : null;
    setForm((f) => ({ open: true, editing: entry.birthday, member, run: f.run + 1, back: true }));
  };
  // Closing an edit, saved or not, returns to the birthday's sheet it came from.
  const closeForm = () => {
    setForm((f) => ({ ...f, open: false }));
    if (form.back) setSheetOpenState(true);
  };

  // A member's first gift idea: the row it hangs on (lib/birthday-list.ts memberGiftRow).
  const createGiftRow = async (entry: BirthdayEntry): Promise<string> => {
    const fields = entry.person ? memberGiftRow(entry.person) : null;
    if (!fields) throw new Error("no member birth date");
    const created = await createBirthday.mutateAsync(fields);
    void queryClient.invalidateQueries({ queryKey: queryKeys.giftIdeaCounts(family?.id ?? "") });
    return created.id;
  };

  const [isImportOpen, setIsImportOpen] = useState(false);

  const handleRetry = () => {
    if (birthdaysError) void refetchBirthdays();
    if (peopleError) void refetchPeople();
  };

  // An entered birthday, or for a member the entry folded into it (the
  // member stays: their date is in Settings).
  const handleDelete = async (entry: BirthdayEntry) => {
    const birthday = entry.birthday;
    if (!birthday) return;
    const ownOfMember = entry.source === "member";
    // Closed in both cases: an open sheet is modal, and its Undo is in a toast.
    setSheetOpen(false);
    try {
      await deleteBirthday.mutateAsync(birthday.id);
      showUndoToast({
        message: ownOfMember ? t("ownEntryRemoved", { name: entry.name }) : t("birthdayDeletedNamed", { name: birthday.name }),
        undoLabel: tCommon("undo"),
        errorMessage: tCommon("undoFailed"),
        onUndo: async () => {
          // The gift ideas were never deleted: the trigger cancelled the
          // cascade along with the delete, so they come back with it.
          if (!family?.id) throw new Error("no family");
          await restoreFromBin(family.id, "birthdays", birthday.id);
          queryClient.invalidateQueries({ queryKey: queryKeys.birthdays(family.id) });
          queryClient.invalidateQueries({ queryKey: queryKeys.giftIdeas(birthday.id) });
          queryClient.invalidateQueries({ queryKey: queryKeys.giftIdeaCounts(family.id) });
        },
      });
    } catch {
      toast.error(t("deleteFailed"));
    }
  };

  // A month on the ring: the first birthday in it, scrolled to and focused.
  const jumpToMonth = (month: number) => {
    const row = document.querySelector<HTMLElement>(`[data-birthday-row][data-month="${month}"]`);
    if (!row) {
      toast(t("monthEmpty", { month: monthNames[month] }));
      return;
    }
    row.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
    row.focus({ preventScroll: true });
  };

  const next = entries[0];
  const nextTurns = next ? turnsKey(next) : null;
  const nextWhen = next ? whenOf(next.daysUntil) : null;
  const ring = (
    <Card className="px-4 py-6" data-testid="birthday-ring">
      <h2 className="text-kiosk-label mb-4 text-center">{t("yearOverview")}</h2>
      <div className="mx-auto w-full max-w-[420px] wall-portrait:max-w-[640px]">
        <BirthdayYearRing
          size={420}
          today={familyDay}
          nextName={next?.name}
          nextTurns={next && nextTurns ? t(nextTurns, { age: next.turns ?? 0 }) : undefined}
          nextWhen={nextWhen ? t(nextWhen.key, { count: nextWhen.count }) : undefined}
          onMonth={jumpToMonth}
          birthdays={entries.map((e) => ({
            id: e.key.replace(":", "-"),
            name: e.name,
            date: e.next,
            daysUntil: e.daysUntil,
            color: e.color ?? "hsl(var(--primary))",
            avatarUrl: e.imageUrl,
          }))}
        />
      </div>
      <p className="mt-3 text-center text-sm text-muted-foreground wall-portrait:text-lg">{t("ringHint")}</p>
    </Card>
  );

  const section = (id: SectionId, list: BirthdayEntry[]) => (
    <section key={id} aria-labelledby={`birthdays-${id}`} data-section={id} className="flex flex-col gap-2">
      <h2 id={`birthdays-${id}`} className="text-kiosk-label px-1 wall-portrait:text-xl">
        {t(SECTION_TITLE[id])} <span className="tabular-nums text-muted-foreground/70">· {list.length}</span>
      </h2>
      {id === "later" ? (
        laterByMonth(list).map((group) => (
          <div key={`${group.year}-${group.month}`} className="flex flex-col gap-1.5">
            <h3 className="px-1 pt-1 text-sm font-semibold text-primary wall-portrait:text-lg">
              {monthNames[group.month - 1]}
              {group.year !== familyDay.getFullYear() && ` ${group.year}`}
            </h3>
            <Card className="overflow-hidden p-0">
              <ul className="divide-y divide-border">
                {group.entries.map((e) => (
                  <BirthdayRow key={e.key} entry={e} ideas={e.birthday ? ideaCounts?.get(e.birthday.id) ?? 0 : 0} onOpen={openSheet} />
                ))}
              </ul>
            </Card>
          </div>
        ))
      ) : (
        <Card className="overflow-hidden p-0">
          <ul className="divide-y divide-border">
            {list.map((e) => (
              <BirthdayRow
                key={e.key}
                entry={e}
                large={id === "soon"}
                ideas={e.birthday ? ideaCounts?.get(e.birthday.id) ?? 0 : 0}
                onOpen={openSheet}
              />
            ))}
          </ul>
        </Card>
      )}
    </section>
  );

  const near = sections.filter((s) => s.id !== "later");
  const later = sections.find((s) => s.id === "later");

  return (
    <main id="main-content" className="min-h-page p-4 md:p-8 safe-area-inset">
      <div className="page-gradient" />
      <div className="relative z-10 mx-auto max-w-6xl">
        <PageHeader
          icon={Cake}
          title={t("title")}
          backHref="/"
          className="mb-6"
          // Nothing while loading or after a failure: "0" would be a claim.
          subtitle={
            ready && entries.length > 0 ? (
              <span data-testid="birthday-summary" className="wall-portrait:text-lg">
                {t("subtitleCount", { count: entries.length })}
                {/* On a phone the sections say it, and the line had no room ("4 in den nächsten 3…"). */}
                {within30 > 0 && <span className="text-primary max-sm:hidden"> · {t("subtitleUpcoming", { count: within30 })}</span>}
              </span>
            ) : undefined
          }
          // On a phone the header has no actions: the FAB adds, and Import
          // sits under the list instead of on a line of its own up here.
          actions={
            <div className="hidden items-center gap-2 sm:flex">
              {/* Not on the wall: an address-book file is a job for a phone or a computer. */}
              <Button
                variant="outline"
                className="min-h-11 gap-2 wall-portrait:hidden"
                onClick={() => setIsImportOpen(true)}
                data-testid="birthday-import-open"
              >
                <Upload className="size-4" aria-hidden="true" />
                {t("import.button")}
              </Button>
              <Button className="hidden min-h-11 gap-2 sm:inline-flex wall-portrait:min-h-14 wall-portrait:text-lg" onClick={openNew}>
                <Plus className="size-4" aria-hidden="true" />
                {t("newButton")}
              </Button>
            </div>
          }
        />

        {error ? (
          <ErrorState onRetry={handleRetry} message={t("errorMessage")} />
        ) : isLoading ? (
          <BirthdaysSkeleton />
        ) : entries.length === 0 ? (
          <Card className="flex flex-col items-center gap-2 p-0 pb-4">
            <EmptyState
              icon={Cake}
              title={t("emptyTitle")}
              description={t("emptyDescription")}
              action={{ label: t("emptyAction"), onClick: openNew, variant: "default" }}
              className="w-full border-0"
            />
            <Button variant="outline" className="min-h-11 gap-2 sm:hidden" onClick={() => setIsImportOpen(true)}>
              <Upload className="size-4" aria-hidden="true" />
              {t("import.button")}
            </Button>
          </Card>
        ) : (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
            className={sideBySide ? "grid grid-cols-[minmax(0,1fr)_minmax(0,24rem)] gap-6" : "flex flex-col"}
          >
            <div className="flex min-w-0 flex-col gap-6">
              {near.map((s) => section(s.id, s.entries))}
              {/* One column (a phone, a portrait tablet, the wall): the ring after the next 30 days. */}
              {!sideBySide && ring}
              {later && section("later", later.entries)}
              <Button variant="outline" className="min-h-11 gap-2 self-center sm:hidden" onClick={() => setIsImportOpen(true)}>
                <Upload className="size-4" aria-hidden="true" />
                {t("import.button")}
              </Button>
            </div>
            {sideBySide && (
              <div>
                <div className="sticky top-4">{ring}</div>
              </div>
            )}
          </motion.div>
        )}
      </div>

      <BirthdaySheet
        entry={openEntry}
        open={sheetOpen && !!openEntry}
        onOpenChange={setSheetOpen}
        onEdit={openEdit}
        onDelete={(e) => void handleDelete(e)}
        onCreateGiftRow={createGiftRow}
      />

      {form.run > 0 && (
        <BirthdayFormSheet
          key={form.run}
          open={form.open}
          onOpenChange={(open) => (open ? setForm((f) => ({ ...f, open })) : closeForm())}
          editing={form.editing}
          people={people}
          familyDay={familyDay}
          member={form.member}
          onSaved={() => closeForm()}
        />
      )}

      <BirthdayImportDialog open={isImportOpen} onOpenChange={setIsImportOpen} existing={birthdays ?? []} />

      {/* The phone's add button; from sm the header has one. */}
      <FAB icon={Plus} onClick={openNew} ariaLabel={t("newButton")} className="sm:hidden" />
    </main>
  );
}
