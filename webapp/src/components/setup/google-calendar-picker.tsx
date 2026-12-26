"use client";

import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Switch } from "@/components/ui/switch";

interface GoogleCalendarPickerProps {
  calendars: { id: string; name: string; color: string }[] | undefined;
  loading: boolean;
  failed: boolean;
  /** Google ids of the calendars shown on the board. */
  enabled: string[];
  disabled: boolean;
  onToggle: (id: string) => void;
}

/** Which of the connected account's calendars to show, in the wizard's calendar step. */
export function GoogleCalendarPicker({ calendars, loading, failed, enabled, disabled, onToggle }: GoogleCalendarPickerProps) {
  const t = useTranslations("setup.calendar");
  if (loading) {
    return <Loader2 className="mx-auto my-4 size-5 animate-spin text-muted-foreground" aria-hidden="true" />;
  }
  if (failed || !calendars?.length) {
    return (
      <p role="status" className="mt-3 text-sm text-muted-foreground">
        {t("googleListFailed")}
      </p>
    );
  }
  return (
    <ul className="mt-3 divide-y divide-border/50" data-testid="setup-google-calendars">
      {calendars.map((calendar) => (
        <li key={calendar.id} className="flex min-h-12 items-center gap-3 py-1">
          <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: calendar.color }} aria-hidden="true" />
          <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{calendar.name}</span>
          <Switch
            aria-label={calendar.name}
            checked={enabled.includes(calendar.id)}
            onCheckedChange={() => onToggle(calendar.id)}
            disabled={disabled}
          />
        </li>
      ))}
    </ul>
  );
}
