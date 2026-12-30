"use client";

import { Plus, TriangleAlert, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { EntitySelector } from "@/components/home-assistant/entity-selector";
import { isPinRequiredError } from "@/components/settings/settings-pin-retry";
import { Button } from "@/components/ui/button";
import { useHomeAssistantEntities } from "@/hooks/use-home-assistant";
import { useSetting, useUpdateSetting } from "@/hooks/use-queries";
import { isPinEntities, MAX_PIN_ENTITIES, mayBePinEntity, parsePinEntities } from "@/lib/ha/pin-entities";
import { SETTINGS_KEYS } from "@/lib/settings-keys";
import { useFamilyStore } from "@/stores/family-store";

/** Hints shown at a time; the next ones move up when one is added. */
const HINTS = 5;

/**
 * "Also ask for the PIN for…": what a family names because nothing says that
 * it opens something (lib/ha/pin-entities.ts). An entity Home Assistant no
 * longer knows stays listed and says so: renamed there, the new one does not ask.
 */
export function PinEntities() {
  const t = useTranslations("settings.homeassistant");
  const familyId = useFamilyStore((s) => s.family?.id);
  const { data: stored } = useSetting<unknown>(SETTINGS_KEYS.haPinEntities, null);
  const update = useUpdateSetting();
  const { data: all } = useHomeAssistantEntities();
  const { data: hints } = useQuery({
    queryKey: ["ha-pin-suggestions", familyId],
    queryFn: async (): Promise<string[]> => {
      const res = await fetch(`/api/homeassistant/pin-suggestions?family_id=${familyId}`);
      if (!res.ok) throw new Error("Failed to look into the scripts");
      return ((await res.json()) as { scripts: string[] }).scripts;
    },
    enabled: !!familyId,
    // A hint: without it the list works just the same.
    retry: false,
    staleTime: 60_000,
  });

  const listed = parsePinEntities(stored);
  // The server then asks for everything that could be on it (lib/ha/opening-guard.ts).
  const damaged = stored !== undefined && stored !== null && !isPinEntities(stored);
  const known = new Map((all ?? []).map((e) => [e.entity_id, e]));
  // Nothing read (Home Assistant away) is not "gone".
  const read = known.size > 0;
  const nameOf = (id: string) => known.get(id)?.name ?? id;
  const full = listed.length >= MAX_PIN_ENTITIES;
  const busy = stored === undefined || update.isPending;
  const missing = (hints ?? []).filter((id) => !listed.includes(id));

  const store = async (next: string[]) => {
    try {
      await update.mutateAsync({ key: SETTINGS_KEYS.haPinEntities, value: next });
    } catch (err) {
      // The PIN screen is back up by itself (useUpdateSetting).
      if (!isPinRequiredError(err)) toast.error(t("safetyAlertsSaveFailed"));
    }
  };
  const add = async (id: string) => {
    if (busy || full || !mayBePinEntity(id) || listed.includes(id)) return;
    await store([...listed, id]);
  };

  return (
    <div className="flex w-full flex-col gap-4 border-t border-border pt-4" data-testid="pin-entities">
      <div>
        <h3 className="text-sm font-medium">{t("pinEntitiesHeading")}</h3>
        <p className="text-sm text-muted-foreground">{t("pinEntitiesHint")}</p>
      </div>

      {damaged && (
        <div role="alert" className="flex flex-col items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-3" data-testid="pin-entities-damaged">
          <p className="flex items-start gap-2 text-sm">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning-strong" aria-hidden="true" />
            {t("pinEntitiesDamaged")}
          </p>
          <Button variant="outline" className="h-auto min-h-11 whitespace-normal bg-card" disabled={busy} onClick={() => void store(listed)}>
            {t("pinEntitiesSaveAgain")}
          </Button>
        </div>
      )}

      {listed.length > 0 && (
        <ul aria-label={t("pinEntitiesHeading")} className="flex flex-col divide-y divide-border rounded-xl border border-border">
          {listed.map((id) => {
            const gone = read && !known.has(id);
            return (
              <li key={id} data-entity-id={id} className="flex items-center gap-3 py-1.5 pl-3 pr-1.5">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm">{nameOf(id)}</p>
                  {known.has(id) && <p className="break-all text-xs text-muted-foreground">{id}</p>}
                  {gone && (
                    <p className="mt-0.5 flex items-start gap-1.5 text-xs">
                      <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
                      {t("pinEntitiesGone")}
                    </p>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-11 shrink-0"
                  aria-label={t("pinEntitiesRemove", { name: nameOf(id) })}
                  disabled={busy}
                  onClick={() => void store(listed.filter((other) => other !== id))}
                >
                  <X className="size-4" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <EntitySelector
        id="pin-entities-pick"
        label={t("pinEntitiesPick")}
        description={full ? t("pinEntitiesFull", { max: MAX_PIN_ENTITIES }) : t("pinEntitiesKinds")}
        value={undefined}
        onChange={(id) => void add(id)}
        disabled={busy || full || !read}
        entities={(all ?? []).filter((e) => mayBePinEntity(e.entity_id) && !listed.includes(e.entity_id))}
        searchPlaceholder={t("pinEntitiesSearch")}
        noneLabel={t("pinEntitiesNone")}
        selectPlaceholder={t("pinEntitiesNone")}
        moreCountLabel={(count) => t("pinEntitiesMore", { count })}
      />

      {missing.length > 0 && !full && (
        <section aria-label={t("pinSuggestionsHeading")} className="rounded-xl border border-border bg-muted/40 p-3" data-testid="pin-suggestions">
          <h3 className="text-sm font-medium">{t("pinSuggestionsHeading")}</h3>
          <p className="text-sm text-muted-foreground">{t("pinSuggestionsHint")}</p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {missing.slice(0, HINTS).map((id) => (
              <li key={id} className="min-w-0 max-w-full">
                <Button
                  variant="outline"
                  className="h-auto min-h-11 max-w-full gap-1.5 whitespace-normal rounded-full bg-card px-3 text-left text-sm"
                  aria-label={t("pinSuggestionsAdd", { name: nameOf(id) })}
                  disabled={busy}
                  onClick={() => void add(id)}
                >
                  <Plus className="size-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words">{nameOf(id)}</span>
                </Button>
              </li>
            ))}
          </ul>
          {missing.length > HINTS && <p className="mt-2 text-xs text-muted-foreground">{t("pinEntitiesMore", { count: missing.length - HINTS })}</p>}
        </section>
      )}
    </div>
  );
}
