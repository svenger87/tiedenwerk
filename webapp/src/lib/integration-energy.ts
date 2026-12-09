/**
 * What `GET /api/integration/v1/energy/current` may read from Home Assistant.
 *
 * The client names nothing: entity IDs come only from the family's energy
 * settings, and only sensors. That is what keeps an `energy:read` token from
 * becoming a way to read arbitrary Home Assistant entities.
 */

import { readEntity } from "@/lib/ha/reading";

export interface SolarConfig {
  solar_power?: string | null;
  solar_energy_today?: string | null;
}

const SENSOR_ID = /^sensor\.[a-z0-9_]+$/;

export function solarSensorIds(config: SolarConfig): { power: string | null; energyToday: string | null } {
  const ok = (id: unknown): string | null => (typeof id === "string" && SENSOR_ID.test(id) ? id : null);
  return { power: ok(config.solar_power), energyToday: ok(config.solar_energy_today) };
}

/** The power sensors (W) of Tiedenwerk's energy settings, in the order the settings show them. */
export const ENERGY_POWER_FIELDS = [
  "solar_power",
  "battery_power",
  "battery_charge_power",
  "battery_discharge_power",
  "grid_power",
  "grid_import_power",
  "grid_export_power",
  "grid_to_battery_power",
  "home_consumption",
] as const;

/** The energy-today sensors (kWh) of Tiedenwerk's energy settings. */
export const ENERGY_TODAY_FIELDS = [
  "solar_energy_today",
  "battery_energy_in",
  "battery_energy_out",
  "grid_import",
  "grid_export",
  "grid_to_battery_energy",
] as const;

export type EnergyPowerField = (typeof ENERGY_POWER_FIELDS)[number];
export type EnergyTodayField = (typeof ENERGY_TODAY_FIELDS)[number];
export type EnergyField = EnergyPowerField | EnergyTodayField | "battery_soc";

/** Every sensor slot of the energy settings. Nothing else is ever read. */
export const ENERGY_FIELDS: readonly EnergyField[] = [...ENERGY_POWER_FIELDS, ...ENERGY_TODAY_FIELDS, "battery_soc"];

export type EnergySensorConfig = Partial<Record<EnergyField, string | null>>;

/**
 * The configured slot → entity ID, keeping only `sensor.*` IDs. A slot set to
 * anything else (a lock, a path, a non-string) is dropped as if unset.
 */
export function energySensorIds(config: EnergySensorConfig): Map<EnergyField, string> {
  const ids = new Map<EnergyField, string>();
  for (const field of ENERGY_FIELDS) {
    const id: unknown = config[field];
    if (typeof id === "string" && SENSOR_ID.test(id)) ids.set(field, id);
  }
  return ids;
}

/** The part of a Home Assistant state an energy reading needs. */
export interface EnergyState {
  state: string;
  attributes: Record<string, unknown>;
  last_updated?: string;
}

export interface EnergyReading {
  value: number | null;
  unit: string | null;
  observed_at: string | null;
}

/** A state as a reading; `unavailable`, `unknown` or anything non-numeric is value null. */
export function toEnergyReading(state: EnergyState): EnergyReading {
  const r = readEntity({ state: state.state });
  const unit = state.attributes.unit_of_measurement;
  return {
    value: r.kind === "number" ? (r.value as number) : null,
    // The raw attribute, untrimmed and "" included: the assistant API output is pinned.
    unit: typeof unit === "string" ? unit : null,
    observed_at: state.last_updated ?? null,
  };
}

/**
 * Why an energy-today reading has no value although its sensor is reported:
 * Home Assistant keeps no statistics or history for it (`no_statistics`), or
 * the statistics could not be read at all (`statistics_unavailable`).
 */
export type EnergyTodayReason = "no_statistics" | "statistics_unavailable";

/**
 * An energy-today reading. `value` is how much the counter grew since local
 * midnight in the family's time zone, from Home Assistant's statistics — the
 * number the energy screens show. `total` is the sensor's raw state, which
 * for a lifetime counter is the lifetime total, never today's.
 */
export interface EnergyTodayReading extends EnergyReading {
  total: number | null;
  reason: EnergyTodayReason | null;
}

/** The power sensors whose sign the family flipped in the energy settings (`EnergyConfig.invert`). */
export type EnergyInvert = Partial<Record<"battery_power" | "grid_power" | "solar_power" | "home_consumption", boolean>>;

/** Today's growth per entity ID, or null when Home Assistant's statistics could not be read at all. */
export type EnergyTodayChanges = ReadonlyMap<string, number | null> | null;

export interface EnergyStatus {
  /** Compatibility (the solar-only response): the same reading plus its entity ID. */
  solar_power: (EnergyReading & { entity_id: string }) | null;
  solar_energy_today: (EnergyReading & { entity_id: string; total: number | null; reason: EnergyTodayReason | null }) | null;
  power: Record<EnergyPowerField, EnergyReading | null>;
  energy_today: Record<EnergyTodayField, EnergyTodayReading | null>;
  battery_soc: EnergyReading | null;
  /** Present (false) only when the family said the house sensor does not count the wallbox: charging cars are then added to `power.home_consumption`. */
  home_includes_wallbox?: false;
  fetched_at: string;
}

/**
 * The response of `/energy/current` from the configured IDs, the states
 * Home Assistant returned and today's change per energy sensor. Only a state
 * whose ID is configured for a slot is looked at, so an extra entity in
 * `states` can never appear. A slot that is unconfigured, or whose sensor
 * Home Assistant does not report, is null.
 *
 * Energy today is never the raw state: a household that put a lifetime
 * counter in the settings (Home Assistant's own energy-dashboard convention)
 * would otherwise be told 1,636 kWh were made today. Without a change for the
 * sensor the value is null with a reason, and the raw state stays in `total`.
 */
export function buildEnergyStatus(
  ids: ReadonlyMap<EnergyField, string>,
  states: ReadonlyMap<string, EnergyState>,
  changes: EnergyTodayChanges,
  now: Date,
  invert: EnergyInvert = {},
): EnergyStatus {
  const reading = (field: EnergyField): EnergyReading | null => {
    const id = ids.get(field);
    const state = id === undefined ? undefined : states.get(id);
    if (!state) return null;
    const r = toEnergyReading(state);
    // The sign the family chose for the energy page (`invert`), so the assistant reads the same number.
    return invert[field as keyof EnergyInvert] === true && r.value !== null ? { ...r, value: r.value === 0 ? 0 : -r.value } : r;
  };
  const today = (field: EnergyTodayField): EnergyTodayReading | null => {
    const r = reading(field);
    if (!r) return null;
    const change = changes === null ? null : (changes.get(ids.get(field)!) ?? null);
    return {
      value: change,
      unit: r.unit,
      observed_at: r.observed_at,
      total: r.value,
      reason: change !== null ? null : changes === null ? "statistics_unavailable" : "no_statistics",
    };
  };
  const solarPower = reading("solar_power");
  const solarToday = today("solar_energy_today");
  return {
    solar_power: solarPower
      ? { value: solarPower.value, unit: solarPower.unit, entity_id: ids.get("solar_power")!, observed_at: solarPower.observed_at }
      : null,
    solar_energy_today: solarToday
      ? {
        value: solarToday.value, unit: solarToday.unit, entity_id: ids.get("solar_energy_today")!,
        observed_at: solarToday.observed_at, total: solarToday.total, reason: solarToday.reason,
      }
      : null,
    power: Object.fromEntries(ENERGY_POWER_FIELDS.map((f) => [f, reading(f)])) as EnergyStatus["power"],
    energy_today: Object.fromEntries(ENERGY_TODAY_FIELDS.map((f) => [f, today(f)])) as EnergyStatus["energy_today"],
    battery_soc: reading("battery_soc"),
    fetched_at: now.toISOString(),
  };
}

/** A Home Assistant base URL we will send the token to, or null. */
export function homeAssistantBase(raw: string): URL | null {
  let base: URL;
  try {
    base = new URL(raw);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    return null;
  }
  return base;
}

/**
 * The family's "house consumption includes the wallbox" setting applied to the
 * answer. On (the default): as it stands. Off: the charging cars' power
 * (`carsW`, watts) is added on top of the house sensor, the number the energy
 * page shows, converted into the unit the sensor reports (W, kW or MW; a
 * sensor in any other unit is left as it is). `home_includes_wallbox: false`
 * is set only when something was added, so a client can tell "added" from
 * "could not add" (no house reading, an unknown charging rate, no car charging).
 */
export function applyWallbox(status: EnergyStatus, includes: boolean, carsW: number | null): EnergyStatus {
  if (includes || carsW === null || carsW === 0) return status;
  const home = status.power.home_consumption;
  if (!home || home.value === null) return status;
  const unit = home.unit?.trim().toLowerCase() ?? "w";
  const perUnit = unit === "w" || unit === "" ? 1 : unit === "kw" ? 1000 : unit === "mw" ? 1_000_000 : null;
  if (perUnit === null) return status;
  return {
    ...status,
    power: { ...status.power, home_consumption: { ...home, value: home.value + carsW / perUnit } },
    home_includes_wallbox: false,
  };
}
