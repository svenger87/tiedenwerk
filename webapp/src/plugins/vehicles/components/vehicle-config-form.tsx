"use client";

/**
 * The settings form of every car, whatever its vendor.
 *
 * There were two: a long one for cars of the "tesla" vendor, with a picker per
 * slot and its own suggestions, and a short one for every other car. They read
 * the same config (config.ts) and fed the same card, so a Renault got fewer
 * slots than a Tesla for no reason but which form it landed on. This is the
 * long one, for every car, with the slots the card has grown since (plugged
 * in, the charging switch) and the switch that lets screens act on the car.
 *
 * What a vendor still adds is a first guess at what its entities are called
 * (`entityPrefixGuess`); once one entity is picked, the car's own name for
 * itself takes over (`devicePrefixOf`).
 */

import { TYPE } from "@/components/type-scale";
import { useMemo, useState, type ComponentType } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import {
  ArrowLeft,
  Battery,
  Car,
  Coins,
  Gauge,
  Info,
  Loader2,
  Monitor,
  Shield,
  Thermometer,
  ToggleRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EntitySelector } from "@/components/home-assistant/entity-selector";
import { useHomeAssistantEntities, useHomeAssistantStatus } from "@/hooks";
import { useCurrency } from "@/hooks/use-currency";
import { parsePrice } from "@/lib/tariff";
import type { Vehicle } from "@/types/database";
import type { HAEntity } from "@/types/home-assistant";
import { normaliseVehicleConfig, type VehicleConfig } from "../config";
import { PRESSURE_UNITS, type PressureUnit } from "../entity-read";
import { vehicleEntityIds, type VehicleEntityConfig } from "../readings";
import { getDriver } from "../drivers/registry";

/**
 * What this car's entities are called, for the pickers to float them up: the
 * first two parts of the object id of the first entity already picked
 * (`model_y` from `sensor.model_y_battery`), else the vendor's guess, else
 * nothing.
 *
 * Home Assistant names entities after the device, so a Model Y called "Model
 * Y" gives `sensor.model_y_batteriestand` and not a "tesla" in sight; the
 * vendor's word is only an opening guess for a car with nothing picked yet.
 */
export function devicePrefixOf(config: VehicleConfig, guess?: string): string | null {
  for (const id of vehicleEntityIds(normaliseVehicleConfig(config))) {
    const object = id.split(".", 2)[1];
    if (!object) continue;
    const parts = object.split("_");
    if (parts.length >= 2) return `${parts[0]}_${parts[1]}`;
    if (parts[0]) return parts[0];
  }
  return guess ?? null;
}

type FieldKey = keyof VehicleEntityConfig;
type Suggest = (e: HAEntity) => boolean;

const dc = (e: HAEntity) => e.attributes.device_class;
const unit = (e: HAEntity) => e.attributes.unit_of_measurement;
const numeric = (e: HAEntity) => ["sensor", "number", "input_number"].includes(e.domain);

const SUGGEST = {
  battery: (e) => numeric(e) && (dc(e) === "battery" || unit(e) === "%"),
  distance: (e) => e.domain === "sensor" && (dc(e) === "distance" || unit(e) === "km" || unit(e) === "mi"),
  power: (e) => e.domain === "sensor" && (dc(e) === "power" || unit(e) === "W" || unit(e) === "kW"),
  energy: (e) => e.domain === "sensor" && (dc(e) === "energy" || unit(e) === "kWh" || unit(e) === "Wh"),
  temperature: (e) => e.domain === "sensor" && (dc(e) === "temperature" || unit(e) === "°C" || unit(e) === "°F"),
  pressure: (e) =>
    e.domain === "sensor" && (dc(e) === "pressure" || ["bar", "psi", "kPa"].includes(String(unit(e) ?? ""))),
  opening: (e) => e.domain === "cover" || (e.domain === "binary_sensor" && ["door", "window", "opening"].includes(String(dc(e)))),
} satisfies Record<string, Suggest>;

/** Every slot, by section, in the order the form shows them, each with what fits it. */
const SECTIONS: Array<{
  id: "battery" | "climate" | "status" | "tyres" | "info";
  icon: ComponentType<{ className?: string }>;
  tone: Tone;
  pairs?: boolean;
  fields: Array<{ key: FieldKey; suggest?: Suggest }>;
}> = [
  {
    id: "battery",
    icon: Battery,
    tone: { badge: "bg-success/10", icon: "text-success" },
    fields: [
      { key: "battery_level", suggest: SUGGEST.battery },
      { key: "battery_range", suggest: SUGGEST.distance },
      { key: "charging_rate", suggest: SUGGEST.power },
      { key: "charger_power", suggest: SUGGEST.power },
      {
        key: "charging_state",
        suggest: (e) => (e.domain === "binary_sensor" && dc(e) === "battery_charging") || (e.domain === "sensor" && dc(e) === "enum"),
      },
      { key: "plugged_in", suggest: (e) => e.domain === "binary_sensor" && (dc(e) === "plug" || dc(e) === "battery_charging") },
      { key: "charge_limit", suggest: (e) => (e.domain === "number" || e.domain === "sensor") && unit(e) === "%" },
      { key: "time_to_full_charge", suggest: (e) => dc(e) === "timestamp" || dc(e) === "duration" },
      { key: "charge_energy_added", suggest: SUGGEST.energy },
      { key: "charge_switch_entity", suggest: (e) => e.domain === "switch" || e.domain === "input_boolean" },
    ],
  },
  {
    id: "climate",
    icon: Thermometer,
    tone: { badge: "bg-orange-500/10", icon: "text-orange-500" },
    fields: [
      { key: "inside_temperature", suggest: SUGGEST.temperature },
      { key: "outside_temperature", suggest: SUGGEST.temperature },
      { key: "climate_state", suggest: (e) => e.domain === "climate" },
    ],
  },
  {
    id: "status",
    icon: Shield,
    tone: { badge: "bg-destructive/10", icon: "text-destructive" },
    fields: [
      { key: "locked", suggest: (e) => e.domain === "lock" || (e.domain === "binary_sensor" && dc(e) === "lock") },
      { key: "doors", suggest: SUGGEST.opening },
      { key: "windows", suggest: SUGGEST.opening },
      { key: "trunk", suggest: SUGGEST.opening },
      { key: "frunk", suggest: SUGGEST.opening },
    ],
  },
  {
    id: "tyres",
    icon: Gauge,
    tone: { badge: "bg-warning/10", icon: "text-warning" },
    pairs: true,
    fields: [
      { key: "tire_pressure_fl", suggest: SUGGEST.pressure },
      { key: "tire_pressure_fr", suggest: SUGGEST.pressure },
      { key: "tire_pressure_rl", suggest: SUGGEST.pressure },
      { key: "tire_pressure_rr", suggest: SUGGEST.pressure },
    ],
  },
  {
    id: "info",
    icon: Info,
    tone: { badge: "bg-info/10", icon: "text-info" },
    fields: [
      { key: "odometer", suggest: SUGGEST.distance },
      { key: "location", suggest: (e) => e.domain === "device_tracker" || e.domain === "person" },
      { key: "state" },
    ],
  },
];

/** A section's icon colours, spelt out in full so Tailwind finds the classes. */
type Tone = { badge: string; icon: string };

function SectionHeading({ icon: Icon, tone, children }: { icon: ComponentType<{ className?: string }>; tone: Tone; children: string }) {
  return (
    <div className="flex items-center gap-3 mb-4">
      <div className={`p-2 rounded-lg ${tone.badge}`}>
        <Icon className={`size-5 ${tone.icon}`} />
      </div>
      <h2 className="font-medium">{children}</h2>
    </div>
  );
}

export function VehicleConfigForm({
  vehicle,
  onConfigChange,
}: {
  vehicle: Vehicle;
  onConfigChange: (config: VehicleConfig) => void;
}) {
  const t = useTranslations("settings.vehicles.form");
  const tVehicles = useTranslations("settings.vehicles");
  const { data: ha, isLoading } = useHomeAssistantStatus();
  const connected = Boolean(ha?.url && ha?.access_token);
  const { data: entities = [] } = useHomeAssistantEntities(undefined, connected);
  const { currency: familyCurrency } = useCurrency();

  // As stored: what is written back keeps every key, `range` included.
  const raw = useMemo(() => (vehicle.config ?? {}) as VehicleConfig, [vehicle.config]);
  // As read: a generic car's legacy `range` is its range.
  const config = useMemo(() => normaliseVehicleConfig(raw), [raw]);
  const prefix = useMemo(
    () => devicePrefixOf(config, getDriver(vehicle.vendor)?.entityPrefixGuess),
    [config, vehicle.vendor],
  );

  // The price as typed: a number field fed back its parsed value loses
  // "0." on the way to "0.35".
  const [priceText, setPriceText] = useState(() => (raw.cost_per_kwh ?? "").toString());
  const [priceFor, setPriceFor] = useState(vehicle.id);
  if (priceFor !== vehicle.id) {
    setPriceFor(vehicle.id);
    setPriceText((raw.cost_per_kwh ?? "").toString());
  }

  const update = (key: keyof VehicleConfig, value: string | number | boolean | undefined) => {
    const next: VehicleConfig = { ...raw, [key]: value === "" ? undefined : value };
    // The range is written as `battery_range` now; a legacy `range` left
    // beside it would come back the moment the range is cleared.
    if (key === "battery_range") delete next.range;
    onConfigChange(next);
  };

  if (isLoading) {
    return (
      <div className="flex items-center gap-3 p-6">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
        <span className="text-muted-foreground">{tVehicles("loading")}</span>
      </div>
    );
  }

  if (!connected) {
    return (
      <div className="p-8 text-center">
        <Car className="size-12 mx-auto mb-4 text-muted-foreground opacity-50" />
        <h2 className={`mb-2 ${TYPE.section}`}>{t("notConnectedTitle")}</h2>
        <p className="text-muted-foreground">{t("notConnectedDescription")}</p>
        <div className="mt-4">
          <Button asChild variant="outline" size="sm">
            <Link href="/settings/homeassistant">
              <ArrowLeft className="size-4 mr-2" />
              {t("notConnectedAction")}
            </Link>
          </Button>
        </div>
      </div>
    );
  }

  const picker = (key: FieldKey, suggest?: Suggest) => (
    <EntitySelector
      key={key}
      id={`vehicle-field-${key}`}
      label={t(`field.${key}.label`)}
      description={t(`field.${key}.description`)}
      value={config[key]}
      onChange={(v) => update(key, v)}
      entities={entities}
      allEntities={entities}
      suggested={suggest}
      priorityPattern={prefix ?? undefined}
      searchPlaceholder={t("searchPlaceholder")}
      noneLabel={t("noneOption")}
      selectPlaceholder={t("entityPlaceholder")}
      moreCountLabel={(count) => t("moreCount", { count })}
    />
  );

  const currency = raw.currency || familyCurrency;
  const tyreUnitLabel = (u: PressureUnit) => (u === "source" ? t("tyreUnitSource") : u);

  return (
    <div className="flex flex-col gap-6">
      <Card className="p-6">
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
      </Card>

      {SECTIONS.map((section) => (
        <Card key={section.id} className="p-6">
          <SectionHeading icon={section.icon} tone={section.tone}>
            {t(`section.${section.id}`)}
          </SectionHeading>
          <div className={section.pairs ? "grid grid-cols-1 sm:grid-cols-2 gap-4" : "flex flex-col gap-4"}>
            {section.fields.map((f) => picker(f.key, f.suggest))}
          </div>
          {section.id === "tyres" && (
            <div className="flex flex-col gap-2 pt-4">
              <Label htmlFor="vehicle-field-tire_pressure_unit">{t("tyreUnitLabel")}</Label>
              <Select
                value={raw.tire_pressure_unit ?? "source"}
                onValueChange={(v) => update("tire_pressure_unit", v as PressureUnit)}
              >
                <SelectTrigger id="vehicle-field-tire_pressure_unit" className="w-full sm:w-64">
                  <SelectValue>{tyreUnitLabel(raw.tire_pressure_unit ?? "source")}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {PRESSURE_UNITS.map((u) => (
                    <SelectItem key={u} value={u}>
                      {tyreUnitLabel(u)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{t("tyreUnitDescription")}</p>
            </div>
          )}
        </Card>
      ))}

      <Card className="p-6">
        <SectionHeading icon={ToggleRight} tone={{ badge: "bg-primary/10", icon: "text-primary" }}>
          {t("section.control")}
        </SectionHeading>
        <div className="flex items-start justify-between gap-4">
          <div>
            <Label htmlFor="vehicle-allow-control" className="font-medium">
              {t("allowControlLabel")}
            </Label>
            <p className="text-xs text-muted-foreground mt-1">{t("allowControlDescription")}</p>
          </div>
          <Switch
            id="vehicle-allow-control"
            aria-label={t("allowControlLabel")}
            checked={raw.allow_control === true}
            onCheckedChange={(v) => update("allow_control", v)}
          />
        </div>
      </Card>

      <Card className="p-6">
        <SectionHeading icon={Monitor} tone={{ badge: "bg-purple-500/10", icon: "text-purple-500" }}>
          {t("section.display")}
        </SectionHeading>
        <div className="flex items-start justify-between gap-4">
          <div>
            <Label htmlFor="vehicle-show-on-screensaver" className="font-medium">
              {t("screensaverLabel")}
            </Label>
            <p className="text-xs text-muted-foreground mt-1">{t("screensaverDescription")}</p>
          </div>
          <Switch
            id="vehicle-show-on-screensaver"
            aria-label={t("screensaverLabel")}
            checked={raw.show_on_screensaver === true}
            onCheckedChange={(v) => update("show_on_screensaver", v)}
          />
        </div>
      </Card>

      <Card className="p-6">
        <SectionHeading icon={Coins} tone={{ badge: "bg-cyan-500/10", icon: "text-cyan-500" }}>
          {t("section.costs")}
        </SectionHeading>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="vehicle-cost-per-kwh">{t("costPerKwhLabel")}</Label>
            <div className="relative">
              <Input
                id="vehicle-cost-per-kwh"
                type="text"
                inputMode="decimal"
                placeholder={t("costPerKwhPlaceholder")}
                value={priceText}
                onChange={(e) => {
                  setPriceText(e.target.value);
                  update("cost_per_kwh", parsePrice(e.target.value.replace(",", ".")));
                }}
                className="pr-20"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">
                {t("costUnit", { currency })}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">{t("costPerKwhDescription")}</p>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="vehicle-currency">{t("currencyLabel")}</Label>
            <Input
              id="vehicle-currency"
              type="text"
              placeholder={familyCurrency}
              value={raw.currency ?? ""}
              onChange={(e) => update("currency", e.target.value)}
            />
            <p className="text-xs text-muted-foreground">{t("currencyDescription", { currency: familyCurrency })}</p>
          </div>
        </div>
      </Card>
    </div>
  );
}
