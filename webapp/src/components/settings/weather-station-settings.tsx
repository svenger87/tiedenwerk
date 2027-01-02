"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Check, ChevronRight, Cloud, Home, Loader2, RadioTower, TriangleAlert, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SettingsLoadGate } from "@/components/settings/settings-load-gate";
import { WeatherStationHaForm } from "@/components/settings/weather-station-ha-form";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { SensorIcon } from "@/components/widgets/weather-station-sensor-icon";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { useTimeFormat } from "@/hooks/use-time-format";
import { StationRefused, useSaveWeatherStation, useWeatherStation } from "@/hooks/use-weather-station";
import { formatNumber } from "@/i18n/format-number";
import { formatDay } from "@/lib/format-day";
import { toLocalDateKey } from "@/lib/local-date";
import type { StationInput } from "@/lib/weather-station/config";
import type { StationSettings, StationSettingsSensor } from "@/lib/weather-station/settings-answer";
import { STATION_PROBLEMS } from "@/lib/weather-station/types";

type Saved = NonNullable<StationSettings["station"]>;

/** "locked": the settings PIN has run out, and its screen is up already, so nothing is said. */
type SaveResult = "saved" | "locked" | "failed";

/** What saves the station, and says what went wrong in words. */
function useStationSave() {
  const t = useTranslations("settings.weather.station");
  const save = useSaveWeatherStation();
  const [error, setError] = useState<string | null>(null);
  const words = (failure: unknown): string | null => {
    const reason = failure instanceof StationRefused ? failure.reason : "failed";
    if (reason === "pin_required") return null;
    const problem = STATION_PROBLEMS.find((p) => p === reason);
    return problem ? t(`problem.${problem}`) : t("saveFailed");
  };
  const run = async (station: StationInput | null): Promise<SaveResult> => {
    setError(null);
    try {
      await save.mutateAsync(station);
      return "saved";
    } catch (failure) {
      setError(words(failure));
      return failure instanceof StationRefused && failure.reason === "pin_required" ? "locked" : "failed";
    }
  };
  return { run, busy: save.isPending, pending: save.isPending ? save.variables : undefined, error, clear: () => setError(null) };
}

/** What is saved now, as a PUT wants it back, with `change` over it. */
const inputOf = (saved: Saved, change: Partial<Pick<StationInput, "name" | "sensors">>): StationInput => ({
  driver: saved.driver,
  config: saved.config,
  ...(saved.stationId ? { stationId: saved.stationId } : {}),
  ...(saved.name ? { name: saved.name } : {}),
  sensors: saved.sensors.map(({ key, name, shown }) => ({ key, shown, ...(name ? { name } : {}) })),
  ...change,
});

function Choice({ id, icon: Icon, title, text }: { id: string; icon: LucideIcon; title: string; text: string }) {
  return (
    <div className="settings-choice">
      <RadioGroupItem id={`station-${id}`} value={id} />
      <Label htmlFor={`station-${id}`}>
        <span className="flex items-center gap-2">
          <Icon className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
          {title}
        </span>
        <span className="text-xs font-normal text-muted-foreground">{text}</span>
      </Label>
    </div>
  );
}

/** Settings -> Weather -> the family's own weather station. */
export function WeatherStationSettings() {
  const query = useWeatherStation();
  return <SettingsLoadGate queries={[query]}>{query.data && <Station settings={query.data} />}</SettingsLoadGate>;
}

function Station({ settings }: { settings: StationSettings }) {
  const t = useTranslations("settings.weather.station");
  const { station: saved, drivers } = settings;
  const save = useStationSave();
  const [chosen, setChosen] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [removing, setRemoving] = useState(false);
  const choice = chosen ?? saved?.driver ?? "none";
  const showForm = choice === "home_assistant" && (!saved || changing);

  const choose = (next: string) => {
    save.clear();
    // Leaving a connected station deletes its names and history: asked first.
    if (next === "none" && saved) setRemoving(true);
    else setChosen(next);
  };
  const remove = async () => {
    const result = await save.run(null);
    if (result === "saved") {
      setChosen(null);
      setChanging(false);
    } else if (result === "failed") toast.error(t("saveFailed"));
  };

  return (
    <div className={saved ? "grid grid-cols-1 items-start gap-6 md:grid-cols-2" : undefined} data-testid="weather-station-settings">
      <Card id="station" data-setting="station" className="min-w-0 p-4">
        <h2 className="flex items-center gap-2 font-medium">
          <RadioTower className="size-5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
          {t("title")}
        </h2>
        <p className="mb-4 mt-1 text-sm text-muted-foreground">{t("hint")}</p>
        <RadioGroup value={choice} onValueChange={choose} aria-label={t("title")}>
          <Choice id="none" icon={Cloud} title={t("none")} text={t("noneText")} />
          {drivers.includes("home_assistant") && <Choice id="home_assistant" icon={Home} title="Home Assistant" text={t("haText")} />}
        </RadioGroup>
        {choice !== "none" && (
          <div className="mt-4 border-t border-border/60 pt-4">
            {showForm ? (
              <WeatherStationHaForm
                saved={saved}
                busy={save.busy}
                error={save.error}
                onSave={async (input) => {
                  if ((await save.run(input)) === "saved") {
                    setChosen(null);
                    setChanging(false);
                  }
                }}
                onCancel={saved ? () => { save.clear(); setChanging(false); } : undefined}
              />
            ) : (
              <Button variant="outline" className="h-auto min-h-11 w-full whitespace-normal" onClick={() => setChanging(true)}>{t("change")}</Button>
            )}
          </div>
        )}
      </Card>
      {saved && <Connected saved={saved} onDisconnect={() => setRemoving(true)} />}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={t("disconnectTitle")}
        description={t("disconnectText")}
        confirmLabel={t("disconnect")}
        onConfirm={() => void remove()}
        confirmTestId="weather-station-disconnect"
      />
    </div>
  );
}

function useMoment() {
  const { formatTime } = useTimeFormat();
  const locale = useIntlLocale();
  return (iso: string) => {
    const at = new Date(iso);
    const time = formatTime(at);
    return toLocalDateKey(at) === toLocalDateKey(new Date()) ? time : `${formatDay(at, locale, "dayMonth")}, ${time}`;
  };
}

/** The connected station: whether it reports, its name, and its sensors with theirs. */
function Connected({ saved, onDisconnect }: { saved: Saved; onDisconnect: () => void }) {
  const t = useTranslations("settings.weather.station");
  const moment = useMoment();
  const locale = useIntlLocale();
  const save = useStationSave();
  // Null is the station itself.
  const [renaming, setRenaming] = useState<{ sensor: StationSettingsSensor | null } | null>(null);
  const { now, problem } = saved;
  const values = (temperature?: number, humidity?: number) =>
    [temperature !== undefined && `${formatNumber(temperature, locale, 1)}°`, humidity !== undefined && t("percent", { value: humidity })].filter(Boolean).join(" · ");
  // A switch shows its new place while it is being saved.
  const list = save.pending?.sensors;
  const shown = (sensor: StationSettingsSensor) => list?.find((s) => s.key === sensor.key)?.shown ?? sensor.shown;
  const change = async (next: Partial<Pick<StationInput, "name" | "sensors">>) => {
    const result = await save.run(inputOf(saved, next));
    if (result === "failed") toast.error(t("saveFailed"));
    return result === "saved";
  };
  const withSensor = (key: string, over: { name?: string; shown?: boolean }) => inputOf(saved, {}).sensors!.map((s) => (s.key === key ? { ...s, ...over } : s));
  const nameOf = (sensor: StationSettingsSensor, i: number) => sensor.name ?? sensor.makerName ?? t("sensorNumber", { number: i + 1 });
  const outdoor = values(now.temperature, now.humidity);

  return (
    <Card className="min-w-0 p-4" data-testid="weather-station-connected">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2>
            <RenameButton label={t("rename", { name: saved.name ?? t("unnamed") })} onClick={() => setRenaming({ sensor: null })}>{saved.name ?? t("unnamed")}</RenameButton>
          </h2>
          {problem === null && !now.quiet ? (
            <p className="mt-0.5 flex items-start gap-1.5 text-sm text-success-strong">
              <Check className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              {t("connected", { time: now.measuredAt ? moment(now.measuredAt) : "" })}
            </p>
          ) : (
            <div className="mt-0.5 flex items-start gap-1.5 text-sm text-warning-strong" role="status">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <p>
                {now.quietSince ? t("quietSince", { time: moment(now.quietSince) }) : t("quiet")}
                {problem && problem !== "old" && ` ${t(`problem.${problem}`)}`}
              </p>
            </div>
          )}
        </div>
        <Button variant="outline" size="sm" className="min-h-11 shrink-0" onClick={onDisconnect}>{t("disconnect")}</Button>
      </div>

      {(outdoor || saved.sensors.length > 0) && (
        <>
          <h3 className="mt-5 text-sm font-medium">{t("sensors")}</h3>
          <p className="text-xs text-muted-foreground">{t("sensorsHint")}</p>
          <ul className="mt-2 divide-y divide-border/60">
            {outdoor && (
              <li className="flex min-h-14 items-center gap-3 py-2">
                <SensorIcon name="outdoor" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{t("outdoor")}</p>
                  <p className="flex flex-wrap gap-x-2 text-xs tabular-nums text-muted-foreground"><span>{outdoor}</span><span>{t("outdoorNote")}</span></p>
                </div>
              </li>
            )}
            {saved.sensors.map((sensor, i) => (
              <li key={sensor.key} className="flex min-h-14 items-center gap-3 py-2">
                <SensorIcon name={nameOf(sensor, i)} />
                <div className="min-w-0 flex-1">
                  <RenameButton label={t("rename", { name: nameOf(sensor, i) })} onClick={() => setRenaming({ sensor })}>{nameOf(sensor, i)}</RenameButton>
                  <p className="flex flex-wrap items-center gap-x-2 text-xs tabular-nums text-muted-foreground">
                    <span>{values(sensor.temperature, sensor.humidity) || t("noValue")}</span>
                    {sensor.batteryLow && (
                      <span className="flex items-center gap-1 text-warning-strong">
                        <TriangleAlert className="size-3" aria-hidden="true" />
                        {t("batteryLow")}
                      </span>
                    )}
                  </p>
                </div>
                <Switch
                  checked={shown(sensor)}
                  disabled={save.busy}
                  aria-label={t("show", { name: nameOf(sensor, i) })}
                  onCheckedChange={(on) => void change({ sensors: withSensor(sensor.key, { shown: on }) })}
                />
              </li>
            ))}
          </ul>
        </>
      )}
      {renaming && (
        <RenameDialog
          title={t(renaming.sensor ? "renameSensor" : "renameStation")}
          name={(renaming.sensor ? renaming.sensor.name : saved.name) ?? ""}
          placeholder={renaming.sensor?.makerName}
          busy={save.busy}
          onClose={() => setRenaming(null)}
          onSave={async (name) => {
            const sensor = renaming.sensor;
            if (await change(sensor ? { sensors: withSensor(sensor.key, { name: name || undefined }) } : { name: name || undefined })) setRenaming(null);
          }}
        />
      )}
    </Card>
  );
}

function RenameButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="-my-2.5 flex min-h-11 py-2.5 max-w-full items-center gap-1 rounded-lg text-left font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  );
}

function RenameDialog({ title, name, placeholder, busy, onClose, onSave }: {
  title: string;
  name: string;
  placeholder?: string;
  busy: boolean;
  onClose: () => void;
  onSave: (name: string) => void;
}) {
  const t = useTranslations("settings.weather.station");
  const common = useTranslations("common");
  const [value, setValue] = useState(name);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) onSave(value.trim());
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="station-rename">{t("nameLabel")}</Label>
            <Input id="station-rename" value={value} maxLength={60} placeholder={placeholder ?? t("namePlaceholder")} autoComplete="off" onChange={(e) => setValue(e.target.value)} />
            <p className="text-xs text-muted-foreground">{t("renameHint")}</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{common("cancel")}</Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />}
              {common("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
