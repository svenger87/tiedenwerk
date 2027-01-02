"use client";

import { useIsFeaturePluginEnabled } from "@/hooks/use-enabled-feature-plugins";

import { useEffect, useMemo, useState } from "react";
import { Loader2, MapPin, Save } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Entity = { entity_id: string; name: string; domain: string };
type Mapping = { person_id: string; tracker_entity_id: string; battery_entity_id?: string | null; battery_state_entity_id?: string | null; geocoded_entity_id?: string | null };

export function PersonLocationAssignment({ personId }: { personId: string }) {
  const enabled = useIsFeaturePluginEnabled("family-locations");
  const t = useTranslations("settings.people");
  const [entities, setEntities] = useState<Entity[]>([]);
  const [mapping, setMapping] = useState<Mapping>({ person_id: personId, tracker_entity_id: "" });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const trackers = useMemo(() => entities.filter((e) => e.domain === "device_tracker"), [entities]);
  const sensors = useMemo(() => entities.filter((e) => e.domain === "sensor"), [entities]);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    (async () => {
      setLoading(true);
      try {
        const response = await fetch("/api/locations/settings", { cache: "no-store" });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "load_failed");
        if (!live) return;
        setEntities(body.entities ?? []);
        const found = (body.mappings ?? []).find((item: Mapping) => item.person_id === personId);
        setMapping(found ? { ...found } : { person_id: personId, tracker_entity_id: "" });
      } catch {
        if (live) toast.error(t("locationLoadFailed"));
      } finally { if (live) setLoading(false); }
    })();
    return () => { live = false; };
  }, [personId, t, enabled]);

  async function save() {
    setSaving(true);
    try {
      const response = await fetch("/api/locations/settings", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ personId, trackerEntityId: mapping.tracker_entity_id || null, batteryEntityId: mapping.battery_entity_id || null, batteryStateEntityId: mapping.battery_state_entity_id || null, geocodedEntityId: mapping.geocoded_entity_id || null }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "save_failed");
      toast.success(mapping.tracker_entity_id ? t("locationSaved") : t("locationRemoved"));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      toast.error(message === "tracker_already_assigned" ? t("locationAlreadyAssigned") : t("locationSaveFailed"));
    } finally { setSaving(false); }
  }

  const noneOption = (noneLabel: string) => <SelectItem value="none">{noneLabel}</SelectItem>;
  if (!enabled) return null;
  if (loading) return <div className="flex items-center gap-2 rounded-lg border p-3 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{t("locationLoading")}</div>;

  return <section className="space-y-3 rounded-lg border p-3">
    <div className="flex items-center gap-2 font-medium"><MapPin className="size-4" />{t("locationAssignmentTitle")}</div>
    <p className="text-xs text-muted-foreground">{t("locationAssignmentDescription")}</p>
    <div className="space-y-1">
      <label className="text-sm">{t("locationTrackerLabel")}</label>
      <Select value={mapping.tracker_entity_id || "none"} onValueChange={(v) => setMapping((m) => ({ ...m, tracker_entity_id: v === "none" ? "" : v }))}>
        <SelectTrigger><SelectValue placeholder={t("locationSelectDevice")} /></SelectTrigger>
        <SelectContent>{noneOption(t("locationNoDevice"))}{trackers.map((e) => <SelectItem key={e.entity_id} value={e.entity_id}>{e.name} · {e.entity_id}</SelectItem>)}</SelectContent>
      </Select>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1"><label className="text-sm">{t("locationBatteryLabel")}</label><Select value={mapping.battery_entity_id || "none"} onValueChange={(v) => setMapping((m) => ({ ...m, battery_entity_id: v === "none" ? null : v }))}><SelectTrigger><SelectValue placeholder={t("locationOptionalSensor")} /></SelectTrigger><SelectContent>{noneOption(t("locationNotAssigned"))}{sensors.filter((e) => /battery.*level|battery_level/i.test(e.entity_id)).map((e) => <SelectItem key={e.entity_id} value={e.entity_id}>{e.name}</SelectItem>)}</SelectContent></Select></div>
      <div className="space-y-1"><label className="text-sm">{t("locationChargingLabel")}</label><Select value={mapping.battery_state_entity_id || "none"} onValueChange={(v) => setMapping((m) => ({ ...m, battery_state_entity_id: v === "none" ? null : v }))}><SelectTrigger><SelectValue placeholder={t("locationOptionalSensor")} /></SelectTrigger><SelectContent>{noneOption(t("locationNotAssigned"))}{sensors.filter((e) => /battery.*state|charging/i.test(e.entity_id)).map((e) => <SelectItem key={e.entity_id} value={e.entity_id}>{e.name}</SelectItem>)}</SelectContent></Select></div>
      <div className="space-y-1 sm:col-span-2"><label className="text-sm">{t("locationAddressLabel")}</label><Select value={mapping.geocoded_entity_id || "none"} onValueChange={(v) => setMapping((m) => ({ ...m, geocoded_entity_id: v === "none" ? null : v }))}><SelectTrigger><SelectValue placeholder={t("locationAutomaticAddress")} /></SelectTrigger><SelectContent>{noneOption(t("locationAutomaticAddress"))}{sensors.filter((e) => /geocoded_location/i.test(e.entity_id)).map((e) => <SelectItem key={e.entity_id} value={e.entity_id}>{e.name}</SelectItem>)}</SelectContent></Select></div>
    </div>
    <div className="flex justify-end"><Button size="sm" onClick={() => void save()} disabled={saving}><Save className="mr-2 size-4" />{saving ? t("locationSaving") : t("locationSave")}</Button></div>
  </section>;
}
