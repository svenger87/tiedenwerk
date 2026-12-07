"use client";

/**
 * The settings form of a car of the "tesla" vendor. Moved out of the driver
 * when every car got the same card; the one settings form for every car
 * replaces it and the generic one (generic-ev-config-form.tsx).
 */


import { useMemo, useState, useEffect, useRef, useCallback } from "react";
import { motion } from "framer-motion";
import { useTranslations } from "next-intl";
import {
  Car,
  Battery,
  Thermometer,
  Loader2,
  Gauge,
  Shield,
  Info,
  Monitor,
  Coins,
  ArrowLeft,
} from "lucide-react";
import { parsePrice } from "@/lib/tariff";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useHomeAssistantStatus,
  useHomeAssistantEntities,
} from "@/hooks";
import type { Vehicle } from "@/types/database";
import type { HAEntity } from "@/types/home-assistant";
import { type VehicleConfig } from "@/plugins/vehicles/config";
import {
  PRESSURE_UNITS,
  type PressureUnit,
} from "@/plugins/vehicles/entity-read";
import {
  vehicleEntityIds,
} from "@/plugins/vehicles/readings";
import { EntitySelector } from "./entity-selector";

// ---------------------------------------------------------------------------
// TeslaConfigForm
// ---------------------------------------------------------------------------
export function TeslaConfigForm({
  vehicle,
  onConfigChange,
}: {
  vehicle: Vehicle;
  onConfigChange: (config: VehicleConfig) => void;
}) {
  const t = useTranslations("settings.tesla");
  const { data: settings, isLoading: loadingSettings } =
    useHomeAssistantStatus();
  const { data: entities = [] } = useHomeAssistantEntities(
    undefined,
    !!settings?.url
  );

  const [editingConfig, setEditingConfig] = useState<VehicleConfig>(

    vehicle.config as VehicleConfig
  );

  // Which entities belong to *this* car.
  //
  // This used to be `entity_id.includes("tesla")`, which is true of almost no
  // real installation: Home Assistant names entities after the device, so a
  // Model Y called "Model Y" produces `sensor.model_y_batteriestand` and not a
  // "tesla" in sight. Every curated list below came back empty and the whole
  // picker fell back to "show all entities".
  //
  // The prefix is inferred from whatever is already configured — the first
  // entity the owner picked tells us what the rest are called — and "tesla" is
  // kept as the opening guess for a car that has nothing configured yet.
  const devicePrefix = useMemo(() => {
    for (const id of vehicleEntityIds(editingConfig)) {
      const [, object] = id.split(".", 2);
      if (!object) continue;
      // Two segments is enough to identify a device without matching half the
      // house: "model_y" from "model_y_batteriestand".
      const parts = object.split("_");
      if (parts.length >= 2) return `${parts[0]}_${parts[1]}`;
      if (parts[0]) return parts[0];
    }
    return null;
  }, [editingConfig]);

  // Tracks whether the user has touched the form. Once dirty, server refetches
  // don't clobber in-progress edits.
  const dirtyRef = useRef(false);

  // Sync edit state from server only until the user starts editing.
  useEffect(() => {
    if (dirtyRef.current) return;
    setEditingConfig(vehicle.config as VehicleConfig);
  }, [vehicle.config]);

  // Reset dirty flag when switching to a different vehicle.
  useEffect(() => {
    dirtyRef.current = false;
  }, [vehicle.id]);

  const isConnected = !!settings?.url && !!settings?.access_token;

  const updateEditingConfig = useCallback(
    (updater: VehicleConfig | ((prev: VehicleConfig) => VehicleConfig)) => {
      dirtyRef.current = true;
      setEditingConfig(updater as VehicleConfig);
    },
    []
  );

  const updateField = (
    field: keyof VehicleConfig,
    value: string | number | boolean | undefined
  ) => {
    updateEditingConfig((prev) => {
      const next = { ...prev, [field]: value === "" ? undefined : value };
      onConfigChange(next);
      return next;
    });
  };

  if (loadingSettings) {
    return (
      <Card>
        <div className="p-6">
          <div className="flex items-center gap-3">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
            <span className="text-muted-foreground">{t("loadingHint")}</span>
          </div>
        </div>
      </Card>
    );
  }

  if (!isConnected) {
    return (
      <Card>
        <div className="p-8 text-center">
          <Car className="size-12 mx-auto mb-4 text-muted-foreground opacity-50" />
          <h2 className="text-lg font-medium mb-2">
            {t("notConnectedTitle")}
          </h2>
          <p className="text-muted-foreground">
            {t("notConnectedDescription")}
          </p>
          <div className="mt-4">
            <Link href="/settings/homeassistant">
              <Button variant="outline" size="sm">
                <ArrowLeft className="size-4 mr-2" />
                {t("backLink")}
              </Button>
            </Link>
          </div>
        </div>
      </Card>
    );
  }


  const isTesla = (e: HAEntity) => {
    const id = e.entity_id.toLowerCase();
    if (devicePrefix && id.includes(devicePrefix.toLowerCase())) return true;
    return id.includes("tesla");
  };

  const allEntities = entities;

  const batterySensors = entities.filter(
    (e) =>
      ((e.domain === "sensor" || e.domain === "number" || e.domain === "input_number") &&
        (e.attributes.device_class === "battery" ||
          e.attributes.unit_of_measurement === "%" ||
          e.entity_id.includes("battery") ||
          e.entity_id.includes("charge"))) ||
      isTesla(e)
  );

  const temperatureSensors = entities.filter(
    (e) =>
      (e.domain === "sensor" &&
        (e.attributes.device_class === "temperature" ||
          e.attributes.unit_of_measurement === "°C" ||
          e.attributes.unit_of_measurement === "°F")) ||
      (isTesla(e) &&
        (e.entity_id.includes("temp") || e.entity_id.includes("climate")))
  );

  const powerSensors = entities.filter(
    (e) =>
      (e.domain === "sensor" &&
        (e.attributes.device_class === "power" ||
          e.attributes.unit_of_measurement === "W" ||
          e.attributes.unit_of_measurement === "kW")) ||
      (isTesla(e) &&
        (e.entity_id.includes("power") ||
          e.entity_id.includes("charg") ||
          e.entity_id.includes("rate")))
  );

  const energySensors = entities.filter(
    (e) =>
      (e.domain === "sensor" &&
        (e.attributes.device_class === "energy" ||
          e.attributes.unit_of_measurement === "kWh" ||
          e.attributes.unit_of_measurement === "Wh")) ||
      (isTesla(e) &&
        (e.entity_id.includes("energy") || e.entity_id.includes("added")))
  );

  const distanceSensors = entities.filter(
    (e) =>
      (e.domain === "sensor" &&
        (e.attributes.device_class === "distance" ||
          e.attributes.unit_of_measurement === "km" ||
          e.attributes.unit_of_measurement === "mi" ||
          e.entity_id.includes("range") ||
          e.entity_id.includes("odometer"))) ||
      (isTesla(e) &&
        (e.entity_id.includes("range") ||
          e.entity_id.includes("odometer") ||
          e.entity_id.includes("distance")))
  );

  const pressureSensors = entities.filter(
    (e) =>
      (e.domain === "sensor" &&
        (e.attributes.device_class === "pressure" ||
          e.attributes.unit_of_measurement === "bar" ||
          e.attributes.unit_of_measurement === "psi" ||
          e.attributes.unit_of_measurement === "kPa" ||
          e.entity_id.includes("tire_pressure"))) ||
      (isTesla(e) && e.entity_id.includes("tire"))
  );

  const vehicleStatusEntities = entities.filter(
    (e) =>
      e.domain === "lock" ||
      (e.domain === "binary_sensor" && isTesla(e)) ||
      isTesla(e)
  );

  const locationEntities = entities.filter(
    (e) =>
      e.domain === "device_tracker" ||
      (isTesla(e) &&
        (e.entity_id.includes("location") ||
          e.entity_id.includes("destination") ||
          e.entity_id.includes("park")))
  );

  const teslaEntities = entities.filter((e) => isTesla(e));

  const climateEntities = entities.filter(
    (e) =>
      e.domain === "climate" ||
      (isTesla(e) &&
        (e.entity_id.includes("climate") || e.entity_id.includes("hvac")))
  );

  return (
    <div className="flex flex-col gap-6">
      {/* Battery & Charging */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
      >
        <Card>
          <div className="p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-lg bg-success/10">
                <Battery className="size-5 text-success" />
              </div>
              <h2 className="font-medium">{t("batteryHeading")}</h2>
            </div>

            <div className="flex flex-col gap-4">
              <EntitySelector
                label={t("batteryLevelLabel")}
                description={t("batteryLevelDescription")}
                value={editingConfig.battery_level}
                onChange={(v) => updateField("battery_level", v)}
                entities={batterySensors}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("rangeLabel")}
                description={t("rangeDescription")}
                value={editingConfig.battery_range}
                onChange={(v) => updateField("battery_range", v)}
                entities={distanceSensors}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("chargeRateLabel")}
                description={t("chargeRateDescription")}
                value={editingConfig.charging_rate}
                onChange={(v) => updateField("charging_rate", v)}
                entities={powerSensors}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("chargeStateLabel")}
                description={t("chargeStateDescription")}
                value={editingConfig.charging_state}
                onChange={(v) => updateField("charging_state", v)}
                entities={teslaEntities}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("chargeLimitLabel")}
                description={t("chargeLimitDescription")}
                value={editingConfig.charge_limit}
                onChange={(v) => updateField("charge_limit", v)}
                entities={batterySensors}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("timeToFullLabel")}
                description={t("timeToFullDescription")}
                value={editingConfig.time_to_full_charge}
                onChange={(v) => updateField("time_to_full_charge", v)}
                entities={teslaEntities}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("chargerPowerLabel")}
                description={t("chargerPowerDescription")}
                value={editingConfig.charger_power}
                onChange={(v) => updateField("charger_power", v)}
                entities={powerSensors}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("chargeEnergyAddedLabel")}
                description={t("chargeEnergyAddedDescription")}
                value={editingConfig.charge_energy_added}
                onChange={(v) => updateField("charge_energy_added", v)}
                entities={energySensors}
                allEntities={allEntities}
              />
            </div>
          </div>
        </Card>
      </motion.div>

      {/* Climate */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.1 }}
      >
        <Card>
          <div className="p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-lg bg-orange-500/10">
                <Thermometer className="size-5 text-orange-500" />
              </div>
              <h2 className="font-medium">{t("climateHeading")}</h2>
            </div>

            <div className="flex flex-col gap-4">
              <EntitySelector
                label={t("insideTempLabel")}
                description={t("insideTempDescription")}
                value={editingConfig.inside_temperature}
                onChange={(v) => updateField("inside_temperature", v)}
                entities={temperatureSensors}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("outsideTempLabel")}
                description={t("outsideTempDescription")}
                value={editingConfig.outside_temperature}
                onChange={(v) => updateField("outside_temperature", v)}
                entities={temperatureSensors}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("climateStateLabel")}
                description={t("climateStateDescription")}
                value={editingConfig.climate_state}
                onChange={(v) => updateField("climate_state", v)}
                entities={climateEntities}
                allEntities={allEntities}
              />
            </div>
          </div>
        </Card>
      </motion.div>

      {/* Vehicle Status */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.2 }}
      >
        <Card>
          <div className="p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-lg bg-destructive/10">
                <Shield className="size-5 text-destructive" />
              </div>
              <h2 className="font-medium">{t("vehicleStatusHeading")}</h2>
            </div>

            <div className="flex flex-col gap-4">
              <EntitySelector
                label={t("lockedLabel")}
                description={t("lockedDescription")}
                value={editingConfig.locked}
                onChange={(v) => updateField("locked", v)}
                entities={vehicleStatusEntities}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("windowsLabel")}
                description={t("windowsDescription")}
                value={editingConfig.windows}
                onChange={(v) => updateField("windows", v)}
                entities={vehicleStatusEntities}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("doorsLabel")}
                description={t("doorsDescription")}
                value={editingConfig.doors}
                onChange={(v) => updateField("doors", v)}
                entities={vehicleStatusEntities}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("trunkLabel")}
                description={t("trunkDescription")}
                value={editingConfig.trunk}
                onChange={(v) => updateField("trunk", v)}
                entities={vehicleStatusEntities}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("frunkLabel")}
                description={t("frunkDescription")}
                value={editingConfig.frunk}
                onChange={(v) => updateField("frunk", v)}
                entities={vehicleStatusEntities}
                allEntities={allEntities}
              />
            </div>
          </div>
        </Card>
      </motion.div>

      {/* Tire Pressure */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.3 }}
      >
        <Card>
          <div className="p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-lg bg-warning/10">
                <Gauge className="size-5 text-warning" />
              </div>
              <h2 className="font-medium">{t("tirePressureHeading")}</h2>
            </div>

            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <EntitySelector
                  label={t("tireFLLabel")}
                  description={t("tireFLDescription")}
                  value={editingConfig.tire_pressure_fl}
                  onChange={(v) => updateField("tire_pressure_fl", v)}
                  entities={pressureSensors}
                  allEntities={allEntities}
                />
                <EntitySelector
                  label={t("tireFRLabel")}
                  description={t("tireFRDescription")}
                  value={editingConfig.tire_pressure_fr}
                  onChange={(v) => updateField("tire_pressure_fr", v)}
                  entities={pressureSensors}
                  allEntities={allEntities}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <EntitySelector
                  label={t("tireRLLabel")}
                  description={t("tireRLDescription")}
                  value={editingConfig.tire_pressure_rl}
                  onChange={(v) => updateField("tire_pressure_rl", v)}
                  entities={pressureSensors}
                  allEntities={allEntities}
                />
                <EntitySelector
                  label={t("tireRRLabel")}
                  description={t("tireRRDescription")}
                  value={editingConfig.tire_pressure_rr}
                  onChange={(v) => updateField("tire_pressure_rr", v)}
                  entities={pressureSensors}
                  allEntities={allEntities}
                />
              </div>

              <div className="pt-2">
                <Label>{t("tirePressureUnitLabel")}</Label>
                <p className="text-xs text-muted-foreground mb-2">
                  {t("tirePressureUnitDescription")}
                </p>
                <Select
                  value={editingConfig.tire_pressure_unit ?? "source"}
                  onValueChange={(v) => updateField("tire_pressure_unit", v as PressureUnit)}
                >
                  <SelectTrigger className="w-full sm:w-64">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PRESSURE_UNITS.map((u) => (
                      <SelectItem key={u} value={u}>
                        {u === "source" ? t("tirePressureUnitSource") : u}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
        </Card>
      </motion.div>

      {/* Vehicle Info */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.4 }}
      >
        <Card>
          <div className="p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-lg bg-info/10">
                <Info className="size-5 text-info" />
              </div>
              <h2 className="font-medium">{t("vehicleInfoHeading")}</h2>
            </div>

            <div className="flex flex-col gap-4">
              <EntitySelector
                label={t("odometerLabel")}
                description={t("odometerDescription")}
                value={editingConfig.odometer}
                onChange={(v) => updateField("odometer", v)}
                entities={distanceSensors}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("locationLabel")}
                description={t("locationDescription")}
                value={editingConfig.location}
                onChange={(v) => updateField("location", v)}
                entities={locationEntities}
                allEntities={allEntities}
              />
              <EntitySelector
                label={t("stateLabel")}
                description={t("stateDescription")}
                value={editingConfig.state}
                onChange={(v) => updateField("state", v)}
                entities={teslaEntities}
                allEntities={allEntities}
              />
            </div>
          </div>
        </Card>
      </motion.div>

      {/* Display toggles */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.5 }}
      >
        <Card>
          <div className="p-6">
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-lg bg-purple-500/10">
                    <Monitor className="size-5 text-purple-500" />
                  </div>
                  <div>
                    <Label className="font-medium">
                      {t("displayScreensaverLabel")}
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      {t("displayScreensaverDescription")}
                    </p>
                  </div>
                </div>
                <Switch
                  aria-label={t("displayScreensaverDescription")}
                  checked={editingConfig.show_on_screensaver ?? false}
                  onCheckedChange={(v) =>
                    updateField("show_on_screensaver", v)
                  }
                />
              </div>

              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-lg bg-purple-500/10">
                    <Monitor className="size-5 text-purple-500" />
                  </div>
                  <div>
                    <Label className="font-medium">
                      {t("displayDashboardLabel")}
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      {t("displayDashboardDescription")}
                    </p>
                  </div>
                </div>
                <Switch
                  aria-label={t("displayDashboardDescription")}
                  checked={editingConfig.show_on_dashboard ?? false}
                  onCheckedChange={(v) =>
                    updateField("show_on_dashboard", v)
                  }
                />
              </div>
            </div>
          </div>
        </Card>
      </motion.div>

      {/* Costs */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.6 }}
      >
        <Card>
          <div className="p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-lg bg-cyan-500/10">
                <Coins className="size-5 text-cyan-500" />
              </div>
              <h2 className="font-medium">{t("costsHeading")}</h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="flex flex-col gap-2">
                <Label>{t("costPerKwhLabel")}</Label>
                <div className="relative">
                  <Input
                    type="number"
                    step="0.01"
                    placeholder={t("costPerKwhPlaceholder")}
                    value={editingConfig.cost_per_kwh ?? ""}
                    onChange={(e) => updateField("cost_per_kwh", parsePrice(e.target.value))}
                    className="pr-16"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">
                    €/kWh
                  </span>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <Label>{t("currencyLabel")}</Label>
                <Input
                  type="text"
                  placeholder={t("currencyPlaceholder")}
                  value={editingConfig.currency || ""}
                  onChange={(e) => updateField("currency", e.target.value)}
                />
              </div>
            </div>
          </div>
        </Card>
      </motion.div>

    </div>
  );
}
