"use client";

import { useCallback, useEffect, useState } from "react";
import { Battery, CheckCircle2, Cloud, Eye, EyeOff, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { useTranslations } from "next-intl";

type Status = { configured: boolean; macHint: string | null };
type DiscoveredField = { key: string; value: number | null; unit?: string; time?: string; displayName?: string; role?: string; category?: string; health?: string; batteryLow?: boolean; show_on_widget?: boolean };
type HistoryPoint = { sensor_key: string; value: number; unit: string | null; observed_at: string };
type Estimate = { source: string; horizonHours: number; outlook: string; tendency24h: string; confidence: string; historySamples: number; stale: boolean; ageMinutes: number | null };

function EcowittAdvancedPanel() {
  const t = useTranslations("settings.ecowitt");
  const [fields, setFields] = useState<DiscoveredField[]>([]);
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [days, setDays] = useState<1|7|30>(1);
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showForecast, setShowForecast] = useState(true);
  const [showSensorReadings, setShowSensorReadings] = useState(true);
  const [showWeatherMap, setShowWeatherMap] = useState(true);

  const refresh = useCallback(async (range: 1|7|30 = 1) => {
    setLoading(true);
    try {
      const [currentResponse, mappingResponse, historyResponse, estimateResponse, widgetSettingsResponse] = await Promise.all([
        fetch("/api/ecowitt/current", { cache: "no-store" }),
        fetch("/api/ecowitt/mappings", { cache: "no-store" }),
        fetch(`/api/ecowitt/history?days=${range}`, { cache: "no-store" }),
        fetch("/api/ecowitt/estimate", { cache: "no-store" }),
        fetch("/api/ecowitt/widget-settings", { cache: "no-store" }),
      ]);
      if (!currentResponse.ok) throw new Error();
      const current = await currentResponse.json();
      const mappings = mappingResponse.ok ? (await mappingResponse.json()).mappings ?? [] : [];
      const widgetSettings = widgetSettingsResponse.ok ? await widgetSettingsResponse.json() : null;
      if (widgetSettings) { setShowForecast(widgetSettings.showForecast !== false); setShowSensorReadings(widgetSettings.showSensorReadings !== false); setShowWeatherMap(widgetSettings.showWeatherMap !== false); }
      const byKey = new Map<string, any>(mappings.map((item: any) => [item.sensor_key, item] as [string, any]));
      setFields((current.data?.fields ?? []).map((field: DiscoveredField) => ({
        ...field,
        displayName: byKey.get(field.key)?.display_name ?? field.displayName ?? field.key,
        role: byKey.get(field.key)?.role ?? field.role ?? (field.category === "battery" ? "battery" : "unassigned"),
        show_on_widget: byKey.get(field.key)?.show_on_widget ?? /^(outdoor\.(temperature|humidity)|wind\.wind_speed|pressure\.relative|rainfall.*rain_rate)$/i.test(field.key),
      })));
      if (historyResponse.ok) setHistory((await historyResponse.json()).samples ?? []);
      if (estimateResponse.ok) setEstimate(await estimateResponse.json());
      setDays(range);
    } catch {
      toast.error(t("readFailed"));
    } finally { setLoading(false); }
  }, [t]);

  useEffect(() => { void refresh(1); }, [refresh]);

  const save = async () => {
    setSaving(true);
    try {
      const response = await fetch("/api/ecowitt/mappings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mappings: fields.map((field) => ({
          sensor_key: field.key,
          display_name: field.displayName?.trim() || field.key,
          role: field.role || "unassigned",
          show_on_widget: field.show_on_widget === true,
        })) }),
      });
      if (!response.ok) throw new Error();
      toast.success(t("mappingsSaved"));
    } catch { toast.error(t("saveFailed")); }
    finally { setSaving(false); }
  };

  const chart = (pattern: RegExp) => {
    const points = history.filter((point) => pattern.test(point.sensor_key));
    if (points.length < 2) return { count: points.length, path: "" };
    const min = Math.min(...points.map((point) => point.value));
    const max = Math.max(...points.map((point) => point.value));
    return {
      count: points.length,
      path: points.map((point, index) => `${index * 500 / (points.length - 1)},${80 - ((point.value - min) / (max - min || 1)) * 70}`).join(" "),
    };
  };
  const charts = [
    { label: t("temperatureHistory"), data: chart(/outdoor\.(temperature|temp)/i) },
    { label: t("pressureHistory"), data: chart(/pressure\.relative/i) },
    { label: t("rainHistory"), data: chart(/rainfall.*(rain_rate|hourly|daily)/i) },
    { label: t("windHistory"), data: chart(/wind\.wind_speed/i) },
  ];
  const weatherFields = fields;
  const roleOptions = [
    ["unassigned","roleUnassigned"],["outdoor","roleOutdoor"],["indoor","roleIndoor"],["garden_hut","roleGardenHut"],
    ["temperature_humidity","roleExtraSensor"],["rain","roleRain"],["wind","roleWind"],["solar_uv","roleSolarUv"],
    ["lightning","roleLightning"],["battery","roleBattery"],["custom","roleCustom"],
  ];

  if (loading && fields.length === 0) return <div className="py-3 text-xs text-muted-foreground">{t("loadingSensors")}</div>;
  return (
    <div className="mt-4 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold">{t("sensorAssignments")}</p>
        <Button size="sm" variant="outline" onClick={() => void refresh(days)} disabled={loading}>
          {loading ? <Loader2 className="size-4 animate-spin" /> : t("refreshData")}
        </Button>
      </div>
      <div className="rounded-lg border divide-y">
        {weatherFields.map((field) => {
          const isBattery = field.role === "battery" || field.category === "battery" || /(battery|voltage|capacitor)/i.test(field.key);
          const isPercent = field.unit?.trim() === "%" && field.value !== null;
          return (
            <div key={field.key} className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(120px,150px)_36px] gap-2 p-2 items-center">
              <div className="min-w-0">
                <Input aria-label={t("sensorName")} className="h-8" value={field.displayName ?? field.key}
                  onChange={(event) => setFields((all) => all.map((item) => item.key === field.key ? {...item,displayName:event.target.value} : item))} />
                <p className="text-xs text-muted-foreground truncate mt-1" title={field.key}>{field.key}</p>
                <p className="text-xs font-medium tabular-nums flex items-center gap-1">
                  {isBattery ? <Battery className="size-3.5 text-emerald-500" aria-hidden="true" /> : null}
                  {field.value === null ? t("sensorMissing") : `${field.value}${field.unit ? ` ${field.unit}` : ""}`}
                  {isBattery && isPercent && <span className="inline-block h-1.5 w-10 rounded-full bg-muted overflow-hidden"><span className="block h-full bg-emerald-500" style={{width:`${Math.max(0,Math.min(100,field.value ?? 0))}%`}} /></span>}
                  {field.batteryLow ? <Badge variant="warning">{t("lowBattery")}</Badge> : null}
                  {field.health === "stale" ? ` · ${t("sensorStale")}` : ""}
                  {field.time && Number.isFinite(Number(field.time)) ? ` · ${t("lastReceived")}: ${new Date(Number(field.time) * 1000).toLocaleTimeString()}` : ""}
                </p>
              </div>
              <select aria-label={t("sensorRole")} className="h-8 rounded-md border bg-background px-2 text-sm"
                value={field.role ?? (isBattery ? "battery" : "unassigned")}
                onChange={(event) => setFields((all) => all.map((item) => item.key === field.key ? {...item,role:event.target.value} : item))}>
                {roleOptions.map(([value,label]) => <option key={value} value={value}>{t(label)}</option>)}
              </select>
              <Button type="button" size="icon" variant={field.show_on_widget ? "outline" : "ghost"} aria-label={field.show_on_widget ? t("hideOnWidget") : t("showOnWidget")} title={field.show_on_widget ? t("hideOnWidget") : t("showOnWidget")} onClick={() => setFields((all) => all.map((item) => item.key === field.key ? {...item,show_on_widget:!item.show_on_widget} : item))}>
                {field.show_on_widget ? <Eye className="size-4" /> : <EyeOff className="size-4 text-muted-foreground" />}
              </Button>
            </div>
          );
        })}
      </div>
      <div className="rounded-lg border p-3 flex items-center justify-between gap-3">
        <div><p className="text-sm font-semibold">{t("forecastWidgetTitle")}</p><p className="text-xs text-muted-foreground">{t("forecastWidgetDescription")}</p></div>
        <Button type="button" size="sm" variant={showForecast ? "default" : "outline"} onClick={async () => { const next = !showForecast; setShowForecast(next); try { const response = await fetch("/api/ecowitt/widget-settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ showForecast: next }) }); if (!response.ok) throw new Error(); } catch { setShowForecast(!next); toast.error(t("saveFailed")); } }}>
          {showForecast ? t("enabled") : t("disabled")}
        </Button>
      </div>
      <div className="rounded-lg border p-3 space-y-3">
        <p className="text-sm font-semibold">{t("displayOptionsTitle")}</p>
        {[{key:"showSensorReadings",label:t("showSensorReadings"),value:showSensorReadings,set:setShowSensorReadings},{key:"showWeatherMap",label:t("showWeatherMap"),value:showWeatherMap,set:setShowWeatherMap}].map((option) => <div key={option.key} className="flex items-center justify-between gap-3"><span className="text-sm">{option.label}</span><Button type="button" size="sm" variant={option.value ? "default" : "outline"} onClick={async () => { const next = !option.value; option.set(next); try { const response = await fetch("/api/ecowitt/widget-settings", { method:"PUT", headers:{"Content-Type":"application/json"}, body:JSON.stringify({ [option.key]: next }) }); if (!response.ok) throw new Error(); } catch { option.set(!next); toast.error(t("saveFailed")); } }}>{option.value ? t("enabled") : t("disabled")}</Button></div>)}
      </div>
      <Button size="sm" onClick={save} disabled={saving}>{saving ? <Loader2 className="size-4 animate-spin mr-2" /> : null}{t("saveSensorAssignments")}</Button>


      {estimate && (
        <section className="rounded-lg border p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t("stationEstimate")}</h3>
            <Badge variant="outline">{t("confidence")}: {estimate.confidence}</Badge>
          </div>
          <p className="text-sm mt-2">{estimate.outlook}</p>
          <p className="text-sm text-muted-foreground mt-1">{estimate.tendency24h}</p>
          <p className="text-xs text-muted-foreground mt-2">{t("stationEstimateSource")} · {estimate.historySamples} {t("samples")}{estimate.stale ? ` · ${t("stale")}` : ""}</p>
        </section>
      )}

      <section className="rounded-lg border p-3">
        <div className="flex items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-semibold">{t("historyTitle")}</h3>
          <div className="flex gap-1">
            {([1,7,30] as const).map((range) => <Button key={range} size="sm" variant={days===range?"default":"outline"} onClick={() => void refresh(range)}>{range}d</Button>)}
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {charts.map(({label,data}) => (
            <div key={label} className="rounded-md bg-muted/20 p-2">
              <p className="text-xs font-medium mb-1">{label}</p>
              {data.path ? <svg viewBox="0 0 500 90" className="w-full h-16" role="img" aria-label={label}>
                <polyline points={data.path} fill="none" stroke="hsl(var(--primary))" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg> : <p className="text-xs text-muted-foreground py-4">{t("historyBuilding")}</p>}
              <p className="text-xs text-muted-foreground">{data.count} {t("samples")}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export function EcowittSettings() {
  const t = useTranslations("settings.ecowitt");
  const [status, setStatus] = useState<Status>({ configured: false, macHint: null });
  const [applicationKey, setApplicationKey] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [mac, setMac] = useState("");
  const [loading, setLoading] = useState(true);
  const [showForecast, setShowForecast] = useState(true);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [panelVersion, setPanelVersion] = useState(0);

  useEffect(() => {
    let active = true;
    fetch("/api/ecowitt/settings", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("status");
        return response.json() as Promise<Status>;
      })
      .then((value) => { if (active) setStatus(value); })
      .catch(() => { if (active) toast.error(t("loadFailed")); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [t]);

  const save = async () => {
    setSaving(true);
    try {
      const response = await fetch("/api/ecowitt/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ application_key: applicationKey, api_key: apiKey, mac }),
      });
      const result = await response.json();
      if (!response.ok) {
        const message = result.error === "device_not_found" ? t("deviceNotFound")
          : result.error === "ecowitt_rejected" ? t("credentialsRejected") : t("saveFailed");
        throw new Error(message);
      }
      setStatus({ configured: true, macHint: `••:••:••:${mac.slice(-8)}` });
      setApplicationKey(""); setApiKey(""); setMac("");
      setPanelVersion((version) => version + 1);
      toast.success(t("saved"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("saveFailed"));
    } finally { setSaving(false); }
  };

  const remove = async () => {
    setRemoving(true);
    try {
      const response = await fetch("/api/ecowitt/settings", { method: "DELETE" });
      if (!response.ok) throw new Error();
      setStatus({ configured: false, macHint: null });
      setPanelVersion((version) => version + 1);
      toast.success(t("removed"));
    } catch { toast.error(t("removeFailed")); }
    finally { setRemoving(false); }
  };

  return (
    <Card className="p-4 mb-6">
      <div className="flex items-center gap-2 mb-1">
        <Cloud className="size-5 text-primary" aria-hidden="true" />
        <h2 className="font-semibold">{t("title")}</h2>
        {status.configured && <CheckCircle2 className="size-4 text-emerald-600 ml-auto" aria-label={t("connected")} />}
      </div>
      <p className="text-sm text-muted-foreground mb-4">{t("description")}</p>
      {loading ? (
        <div className="flex justify-center py-4"><Loader2 className="size-5 animate-spin" /></div>
      ) : (
        <>
          {status.configured && (
            <div className="rounded-lg bg-muted/50 p-3 mb-4 text-sm">
              <p className="font-medium">{t("connected")}</p>
              <p className="text-muted-foreground">{t("stationMac", { mac: status.macHint ?? "" })}</p>
              <div className="flex flex-wrap gap-2 mt-3">
                <Button variant="outline" size="sm" onClick={() => setPanelVersion((version) => version + 1)} disabled={removing || saving}>
                  {t("discover")}
                </Button>
                <Button variant="outline" size="sm" onClick={remove} disabled={removing || saving}>
                  {removing ? <Loader2 className="size-4 animate-spin mr-2" /> : <Trash2 className="size-4 mr-2" />}
                  {t("disconnect")}
                </Button>
              </div>
            </div>
          )}
          {status.configured && <EcowittAdvancedPanel key={panelVersion} />}
          <div className="space-y-3 mt-4">
            <div className="space-y-1">
              <Label htmlFor="ecowitt-application-key">{t("applicationKey")}</Label>
              <Input id="ecowitt-application-key" value={applicationKey} onChange={(event) => setApplicationKey(event.target.value)} autoComplete="off" placeholder={status.configured ? t("replaceSecret") : ""} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ecowitt-api-key">{t("apiKey")}</Label>
              <Input id="ecowitt-api-key" value={apiKey} onChange={(event) => setApiKey(event.target.value)} autoComplete="off" placeholder={status.configured ? t("replaceSecret") : ""} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ecowitt-mac">{t("mac")}</Label>
              <Input id="ecowitt-mac" value={mac} onChange={(event) => setMac(event.target.value)} autoComplete="off" placeholder="AA:BB:CC:DD:EE:FF" />
            </div>
            <p className="text-xs text-muted-foreground">{t("help")}</p>
            <Button className="w-full" onClick={save} disabled={saving || removing || !applicationKey.trim() || !apiKey.trim() || !mac.trim()}>
              {saving && <Loader2 className="size-4 animate-spin mr-2" />}
              {t("save")}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}
