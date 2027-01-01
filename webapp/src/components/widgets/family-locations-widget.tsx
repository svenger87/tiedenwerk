"use client";

import { useIsFeaturePluginEnabled } from "@/hooks/use-enabled-feature-plugins";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Battery, BatteryCharging, MapPin, Navigation } from "lucide-react";
import { Card } from "@/components/ui/card";
import { useSetting } from "@/hooks";

type Row = { personId: string; personName: string; color: string | null; state: string; zoneName?: string | null; addressLabel: string | null; displayLocation?: string | null; batteryPercent: number | null; batteryState: string | null; capturedAt: string | null };
function age(value: string | null) { if (!value) return "Zeitpunkt unbekannt"; const m = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60000)); return m < 1 ? "gerade eben" : m < 60 ? `vor ${m} Min.` : `vor ${Math.floor(m / 60)} Std.`; }
export function FamilyLocationsWidget() {
  const enabled = useIsFeaturePluginEnabled("family-locations");
  const [rows, setRows] = useState<Row[]>([]);
  // Per-person visibility is managed in Settings → Family & People.
  // Missing entries default to visible so existing households keep their current display.
  const { data: locationLabelVisibility = {} } = useSetting<Record<string, boolean>>("family_location_labels", {});
  useEffect(() => { let live = true; const load = async () => { try { const r = await fetch("/api/locations", { cache: "no-store" }); if (!r.ok) return; const b = await r.json(); if (live) setRows(b.locations ?? []); } catch { /* Dashboard remains usable while HA is offline. */ } }; void load(); const t = window.setInterval(load, 60_000); return () => { live = false; window.clearInterval(t); }; }, []);
  if (!enabled) return null;
  return <Card className="p-4 sm:col-span-2 lg:col-span-2" data-testid="family-locations-widget"><div className="mb-3 flex items-center justify-between"><div className="flex items-center gap-2 font-semibold"><MapPin className="size-4"/>Familien-Standorte</div><Link href="/locations" className="text-xs text-primary hover:underline">Karte öffnen</Link></div><div className="grid gap-3 sm:grid-cols-2">{rows.length === 0 ? <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Noch keine Standortdaten verfügbar. Prüfe die Tracker-Zuordnung und ob Home Assistant GPS-Koordinaten liefert.</div> : rows.map((r) => { const place = r.displayLocation || r.zoneName || r.addressLabel || (r.state === "home" ? "Zuhause" : r.state === "not_home" ? "Unterwegs" : r.state || "Standort unbekannt"); const stale = !r.capturedAt || Date.now() - new Date(r.capturedAt).getTime() > 15 * 60_000; return <div key={r.personId} className="flex min-w-0 items-center gap-3 rounded-lg border p-3"><div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted" style={{ color: r.color || undefined }}><Navigation className="size-4"/></div><div className="min-w-0 flex-1"><p className="font-medium">{r.personName}</p>{locationLabelVisibility[r.personId] !== false && <p className="truncate text-sm" title={place}>{place}</p>}<p className={`text-xs ${stale ? "text-warning" : "text-muted-foreground"}`}>{stale ? "Standort möglicherweise veraltet · " : ""}{age(r.capturedAt)}</p></div><div className="flex shrink-0 items-center gap-1 text-sm">{r.batteryState === "charging" ? <BatteryCharging className="size-4 text-success"/> : <Battery className="size-4 text-muted-foreground"/>}{r.batteryPercent == null ? "–" : `${Math.round(r.batteryPercent)}%`}</div></div>; })}</div></Card>;
}
