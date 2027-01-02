"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { EntitySelector } from "@/components/home-assistant/entity-selector";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StationRefused, useStationEntities } from "@/hooks/use-weather-station";
import type { StationInput } from "@/lib/weather-station/config";
import type { HaStationConfig, HaStationEntities, HaStationEntity } from "@/lib/weather-station/drivers/home-assistant";
import type { StationSettings } from "@/lib/weather-station/settings-answer";
import { STATION_MEASURES, type StationMeasure } from "@/lib/weather-station/types";
import type { HAEntity } from "@/types/home-assistant";

type Saved = NonNullable<StationSettings["station"]>;
/** An extra sensor while it is being put together; `name` and `shown` go along when its entities change. */
interface SensorRow {
  id: number;
  temperatureC?: string;
  humidityPct?: string;
  battery?: string;
  name?: string;
  shown: boolean;
}
interface Draft {
  name: string;
  entities: Partial<Record<StationMeasure, string>>;
  sensors: SensorRow[];
}

/** As the server names a sensor: by its first entity (haSensorKey). */
const keyOf = (row: SensorRow) => row.temperatureC ?? row.humidityPct ?? row.battery;

function draftOf(saved: Saved | null, suggested: HaStationEntities["suggested"]): Draft {
  if (!saved) return { name: "", entities: suggested, sensors: [] };
  const config = saved.config as HaStationConfig;
  const choices = new Map(saved.sensors.map((s) => [s.key, s]));
  return {
    name: saved.name ?? "",
    entities: config.entities,
    sensors: config.sensors.map((sensor, id) => {
      const choice = choices.get(keyOf({ ...sensor, id, shown: true }) ?? "");
      return { ...sensor, id, name: choice?.name, shown: choice?.shown ?? true };
    }),
  };
}

function inputOf({ name, entities, sensors }: Draft): StationInput {
  const rows = sensors.filter(keyOf);
  return {
    driver: "home_assistant",
    config: {
      entities: Object.fromEntries(Object.entries(entities).filter(([, id]) => id)),
      sensors: rows.map(({ temperatureC, humidityPct, battery }) => ({
        ...(temperatureC ? { temperatureC } : {}), ...(humidityPct ? { humidityPct } : {}), ...(battery ? { battery } : {}),
      })),
    },
    ...(name.trim() ? { name: name.trim() } : {}),
    sensors: rows.map((row) => ({ key: keyOf(row)!, shown: row.shown, ...(row.name ? { name: row.name } : {}) })),
  };
}

const asHaEntity = ({ id, name, value, unit }: HaStationEntity): HAEntity => ({
  entity_id: id, domain: id.split(".")[0], name, state: value, attributes: { unit_of_measurement: unit }, last_changed: "",
});

/** Which Home Assistant sensor measures what, for a station that is set up there. */
export function WeatherStationHaForm({ saved, busy, error, onSave, onCancel }: {
  saved: Saved | null;
  busy: boolean;
  error: string | null;
  onSave: (station: StationInput) => void;
  onCancel?: () => void;
}) {
  const t = useTranslations("settings.weather.station");
  const { data, error: failure, refetch, isFetching } = useStationEntities(true);

  if (!data && failure) {
    const reason = failure instanceof StationRefused ? failure.reason : "failed";
    return (
      <div className="space-y-3" role="status">
        <p className="text-sm">{reason === "not_connected" ? t("problem.not_connected") : t("haNotRead")}</p>
        {reason === "not_connected" ? (
          <Button variant="outline" asChild className="h-auto min-h-11 w-full whitespace-normal">
            <Link href="/settings/homeassistant">{t("haSetUp")}</Link>
          </Button>
        ) : (
          <Button variant="outline" className="w-full" disabled={isFetching} onClick={() => void refetch()}>{t("tryAgain")}</Button>
        )}
      </div>
    );
  }
  if (!data) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        {t("haReading")}
      </p>
    );
  }
  if (data.entities.length === 0 && !saved) return <p className="text-sm">{t("haNothing")}</p>;
  return <Choices found={data} saved={saved} busy={busy} error={error} onSave={onSave} onCancel={onCancel} />;
}

function Choices({ found, saved, busy, error, onSave, onCancel }: {
  found: HaStationEntities;
  saved: Saved | null;
  busy: boolean;
  error: string | null;
  onSave: (station: StationInput) => void;
  onCancel?: () => void;
}) {
  const t = useTranslations("settings.weather.station");
  const common = useTranslations("common");
  const [draft, setDraft] = useState<Draft>(() => draftOf(saved, found.suggested));
  const input = inputOf(draft);
  const empty = Object.keys(input.config.entities as object).length + (input.sensors?.length ?? 0) === 0;

  const fitting = (measure: StationMeasure) => found.entities.filter((e) => e.fits.includes(measure));
  // A measure no sensor fits is not asked about, unless one was chosen for it that is gone now.
  const measures = STATION_MEASURES.filter((m) => draft.entities[m] || fitting(m).length > 0);
  const setRow = (id: number, change: Partial<SensorRow>) =>
    setDraft((d) => ({ ...d, sensors: d.sensors.map((row) => (row.id === id ? { ...row, ...change } : row)) }));

  const picker = (id: string, label: string, value: string | undefined, entities: HaStationEntity[], onChange: (value: string | undefined) => void, hint?: string) => (
    <EntitySelector
      key={id}
      id={id}
      label={label}
      description={hint ?? ""}
      value={value}
      onChange={(next) => onChange(next || undefined)}
      entities={entities.map(asHaEntity)}
      searchPlaceholder={t("searchSensor")}
      noneLabel={t("notUsed")}
      selectPlaceholder={t("notUsed")}
      moreCountLabel={(count) => t("moreSensors", { count })}
    />
  );

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!empty && !busy) onSave(input);
      }}
    >
      <div className="flex flex-col gap-2">
        <Label htmlFor="station-name">{t("nameLabel")}</Label>
        <Input id="station-name" value={draft.name} maxLength={60} placeholder={t("namePlaceholder")} autoComplete="off" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      </div>
      <p className="text-xs text-muted-foreground">{t("pickHint")}</p>
      {measures.map((measure) =>
        picker(
          `station-${measure}`, t(`measure.${measure}`), draft.entities[measure], fitting(measure),
          (value) => setDraft((d) => ({ ...d, entities: { ...d.entities, [measure]: value } })),
          measure === "pressureHpa" ? t("pressureHint") : undefined,
        ),
      )}

      <div className="border-t border-border/60 pt-4">
        <h3 className="text-sm font-medium">{t("extraHeading")}</h3>
        <p className="text-xs text-muted-foreground">{t("extraHint")}</p>
      </div>
      {draft.sensors.map((row, i) => {
        // One entity can stand for one sensor only.
        const taken = new Set(draft.sensors.filter((r) => r.id !== row.id).map(keyOf));
        const free = (list: HaStationEntity[]) => list.filter((e) => !taken.has(e.id));
        return (
          <div key={row.id} role="group" aria-label={row.name ?? t("sensorNumber", { number: i + 1 })} className="min-w-0 space-y-3 rounded-xl border border-border p-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{row.name ?? t("sensorNumber", { number: i + 1 })}</h4>
              <Button
                type="button" variant="ghost" size="icon" aria-label={t("sensorRemove", { number: i + 1 })}
                onClick={() => setDraft((d) => ({ ...d, sensors: d.sensors.filter((r) => r.id !== row.id) }))}
              >
                <Trash2 className="size-4" aria-hidden="true" />
              </Button>
            </div>
            {picker(`station-sensor-${row.id}-temperature`, t("measure.temperatureC"), row.temperatureC, free(fitting("temperatureC")), (temperatureC) => setRow(row.id, { temperatureC }))}
            {picker(`station-sensor-${row.id}-humidity`, t("measure.humidityPct"), row.humidityPct, free(fitting("humidityPct")), (humidityPct) => setRow(row.id, { humidityPct }))}
            {picker(`station-sensor-${row.id}-battery`, t("sensorBattery"), row.battery, free(found.entities.filter((e) => e.battery)), (battery) => setRow(row.id, { battery }))}
          </div>
        );
      })}
      <Button
        type="button" variant="outline" className="h-auto min-h-11 w-full whitespace-normal" disabled={draft.sensors.length >= 40}
        onClick={() => setDraft((d) => ({ ...d, sensors: [...d.sensors, { id: Math.max(-1, ...d.sensors.map((r) => r.id)) + 1, shown: true }] }))}
      >
        <Plus className="mr-2 size-4" aria-hidden="true" />
        {t("sensorAdd")}
      </Button>

      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      <div className="flex gap-2">
        {onCancel && <Button type="button" variant="outline" className="flex-1" disabled={busy} onClick={onCancel}>{common("cancel")}</Button>}
        <Button type="submit" className="flex-1" disabled={empty || busy}>
          {busy && <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />}
          {saved ? common("save") : t("connect")}
        </Button>
      </div>
    </form>
  );
}
