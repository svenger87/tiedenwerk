"use client";

/**
 * The settings form of a car of the "generic-ev" vendor: one entity picker
 * per thing a car can tell. Moved out of the driver when every car got the
 * same card; the one settings form for every car replaces it and the Tesla
 * form (tesla-config-form.tsx).
 */

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { useHomeAssistantStatus, useHomeAssistantEntities } from "@/hooks";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { Vehicle } from "@/types/database";
import type { HAEntity } from "@/types/home-assistant";
import { normaliseVehicleConfig, type VehicleConfig } from "../config";
import { vehicleEntityIds, type VehicleEntityConfig } from "../readings";
import { EntitySelector } from "./entity-selector";

/** The slots this driver offers, in the order the form shows them. */
const FIELDS: Array<{
  key: keyof VehicleEntityConfig;
  labelKey: string;
  /** Domains and device classes worth suggesting first. */
  match?: (e: HAEntity) => boolean;
}> = [
  { key: "battery_level", labelKey: "field.batteryLevel",
    match: (e) => e.attributes.device_class === "battery" || e.attributes.unit_of_measurement === "%" },
  { key: "battery_range", labelKey: "field.range",
    match: (e) => e.attributes.device_class === "distance" },
  { key: "charging_state", labelKey: "field.chargingState",
    match: (e) => e.domain === "binary_sensor" || e.attributes.device_class === "enum" },
  { key: "charger_power", labelKey: "field.chargePower",
    match: (e) => e.attributes.device_class === "power" },
  { key: "time_to_full_charge", labelKey: "field.timeToFull",
    match: (e) => e.attributes.device_class === "timestamp" || e.attributes.device_class === "duration" },
  { key: "charge_limit", labelKey: "field.chargeLimit",
    match: (e) => e.domain === "number" || e.attributes.unit_of_measurement === "%" },
  { key: "inside_temperature", labelKey: "field.insideTemperature",
    match: (e) => e.attributes.device_class === "temperature" },
  { key: "outside_temperature", labelKey: "field.outsideTemperature",
    match: (e) => e.attributes.device_class === "temperature" },
  { key: "locked", labelKey: "field.locked", match: (e) => e.domain === "lock" },
  { key: "doors", labelKey: "field.doors",
    match: (e) => e.attributes.device_class === "door" || e.domain === "cover" },
  { key: "windows", labelKey: "field.windows",
    match: (e) => e.attributes.device_class === "window" || e.domain === "cover" },
  { key: "trunk", labelKey: "field.trunk", match: (e) => e.domain === "cover" },
  { key: "odometer", labelKey: "field.odometer",
    match: (e) => e.attributes.device_class === "distance" },
  { key: "location", labelKey: "field.location", match: (e) => e.domain === "device_tracker" },
  { key: "state", labelKey: "field.state" },
];

export function GenericEvConfigForm({
  vehicle,
  onConfigChange,
}: {
  vehicle: Vehicle;
  onConfigChange: (config: VehicleConfig) => void;
}) {
  const t = useTranslations("vehicles.drivers.generic-ev");
  const tCard = useTranslations("vehicles.card");
  const config = useMemo(() => (vehicle.config ?? {}) as VehicleConfig, [vehicle.config]);
  const { data: ha } = useHomeAssistantStatus();
  const haConnected = Boolean(ha?.url && ha?.access_token);
  const { data: entities = [] } = useHomeAssistantEntities(undefined, haConnected);

  // Same trick as the Tesla driver: the entities already configured say what
  // this car's are called, so the suggestions narrow to that device.
  const devicePrefix = useMemo(() => {
    for (const id of vehicleEntityIds(normaliseVehicleConfig(config))) {
      const object = id.split(".", 2)[1];
      const parts = object?.split("_") ?? [];
      if (parts.length >= 2) return `${parts[0]}_${parts[1]}`;
      if (parts[0]) return parts[0];
    }
    return null;
  }, [config]);

  const update = (key: keyof VehicleConfig, value: string) =>
    onConfigChange({ ...config, [key]: value || undefined });

  if (!haConnected) {
    return <p className="text-sm text-muted-foreground">{tCard("haNotConnected")}</p>;
  }

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        {t("section.entities")}
      </h3>
      <p className="text-xs text-muted-foreground">{t("section.entitiesHint")}</p>
      {FIELDS.map((f) => {
        const suggested = entities.filter(
          (e) =>
            (!devicePrefix || e.entity_id.toLowerCase().includes(devicePrefix)) &&
            (!f.match || f.match(e)),
        );
        return (
          <EntitySelector
            key={f.key}
            label={t(f.labelKey)}
            description=""
            value={config[f.key] ?? (f.key === "battery_range" ? config.range : undefined)}
            onChange={(v) => update(f.key, v)}
            entities={suggested.length > 0 ? suggested : entities}
            allEntities={entities}
          />
        );
      })}
      <div className="flex items-center justify-between gap-4 pt-2">
        <div>
          <Label htmlFor={`show-on-screensaver-${vehicle.id}`} className="font-medium">
            {t("showOnScreensaver")}
          </Label>
          <p className="text-xs text-muted-foreground">{t("showOnScreensaverDescription")}</p>
        </div>
        <Switch
          id={`show-on-screensaver-${vehicle.id}`}
          checked={config.show_on_screensaver ?? false}
          onCheckedChange={(v) => onConfigChange({ ...config, show_on_screensaver: v })}
        />
      </div>
    </div>
  );
}
