"use client";

import { SlidersHorizontal, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PersonChip } from "@/components/person-chip";
import type { Person } from "@/types/database";
import type { TodoFilters } from "./use-todo-filters";

/**
 * The filters above the list: a chip per person, "All" first, and one small
 * menu for open/done and once/repeating. They used to be three buttons that
 * all read "All" and differed only by an icon.
 */
export function TodoFilterBar({
  filters,
  people,
  filterPerson,
}: {
  filters: TodoFilters;
  people: Person[] | undefined;
  /** The person filter as the list applies it: "all" once that person is gone. */
  filterPerson: string;
}) {
  const t = useTranslations("todos");
  const { setFilterPerson, filterStatus, setFilterStatus, filterRecurrence, setFilterRecurrence } = filters;
  const menuActive = filterStatus !== "all" || filterRecurrence !== "all";
  const anyActive = menuActive || filterPerson !== "all";
  const menuLabel = [
    filterStatus === "active" ? t("filterStatusOpen") : filterStatus === "completed" ? t("filterStatusDone") : null,
    filterRecurrence === "recurring" ? t("filterRecurring") : filterRecurrence === "once" ? t("filterOnce") : null,
  ].filter(Boolean).join(" · ");

  return (
    <div className="mb-4 flex items-center gap-2 sm:flex-wrap" data-testid="todo-filters">
      {/* One row that scrolls sideways on a phone, so the chips do not push the tasks down. */}
      <div
        role="group"
        aria-label={t("filterByPerson")}
        className="-mx-4 flex min-w-0 flex-1 items-center gap-2 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0"
      >
        <PersonChip
          name={t("filterAll")}
          color="hsl(var(--month-primary))"
          selected={filterPerson === "all"}
          onClick={() => setFilterPerson("all")}
          className="min-h-11 shrink-0 wall-portrait:min-h-14 wall-portrait:text-lg"
        />
        {(people ?? []).map((person) => (
          <PersonChip
            key={person.id}
            name={person.name}
            color={person.color}
            selected={filterPerson === person.id}
            onClick={() => setFilterPerson(filterPerson === person.id ? "all" : person.id)}
            className="min-h-11 shrink-0 wall-portrait:min-h-14 wall-portrait:text-lg"
          />
        ))}
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-2">
        {anyActive && (
          <Button
            variant="ghost"
            size="sm"
            className="min-h-11 gap-1.5 text-month-primary hover:text-month-primary"
            onClick={() => {
              setFilterPerson("all");
              setFilterStatus("all");
              setFilterRecurrence("all");
            }}
          >
            <X className="size-3.5" aria-hidden="true" />
            {/* Icon only on a phone: the label pushed the person chips out of view. */}
            <span className="max-sm:sr-only">{t("filterClear")}</span>
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant={menuActive ? "default" : "outline"} size="sm" className="min-h-11 gap-2 wall-portrait:min-h-14 wall-portrait:text-lg">
              <SlidersHorizontal className="size-4" aria-hidden="true" />
              {menuActive ? menuLabel : t("filterMenu")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>{t("filterStatus")}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={filterStatus} onValueChange={(v) => setFilterStatus(v as typeof filterStatus)}>
              <DropdownMenuRadioItem value="all">{t("filterAll")}</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="active">{t("filterStatusOpen")}</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="completed">{t("filterStatusDone")}</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{t("filterRecurrence")}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={filterRecurrence} onValueChange={(v) => setFilterRecurrence(v as typeof filterRecurrence)}>
              <DropdownMenuRadioItem value="all">{t("filterAll")}</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="recurring">{t("filterRecurring")}</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="once">{t("filterOnce")}</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
