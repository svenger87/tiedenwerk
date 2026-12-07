/**
 * One config model for every car.
 *
 * The Tesla driver and the generic driver each had their own config type
 * (`TeslaConfig`, `GenericEvConfig`) for what is the same row: entity ids, one
 * per thing a car can tell you (readings.ts), plus a few display settings.
 * Four places folded the generic driver's legacy `range` key in by hand. This
 * is that row, read once.
 *
 * It also says which of a car's entities a screen may *act* through. That is
 * off until the household switches it on for the car (`allow_control`), for
 * every screen of the family at once; and the server refuses a command to one
 * of those entities while it is off (`vehicleControlEntityIds`,
 * app/api/homeassistant/services/route.ts), so hiding the buttons is not the
 * only thing standing between a screen and the car's lock.
 */

import type { TileControl } from "@/lib/ha/domains";
import type { PressureUnit } from "./entity-read";
import type { VehicleEntityConfig } from "./readings";

export interface VehicleConfig extends VehicleEntityConfig {
  /** @deprecated Use `battery_range`. Still read, for generic configs written before 1.8. */
  range?: string;
  /** Lock, climate and charging may be controlled from the family's screens. Absent = off. */
  allow_control?: boolean;
  show_on_screensaver?: boolean;
  show_on_dashboard?: boolean;
  /** How to display tyre pressure. "source" keeps whatever the sensor reports. */
  tire_pressure_unit?: PressureUnit;
  /** The price of a kWh, for the charging cost; no cost is shown without one. */
  cost_per_kwh?: number;
  currency?: string;
}

/**
 * A `vehicles.config` as stored → the config every view reads. Anything but an
 * object is an empty config; the legacy `range` is read as `battery_range`.
 * (The assistant's view, lib/vehicles/status.ts, keeps its own variant.)
 */
export function normaliseVehicleConfig(raw: unknown): VehicleConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const config = raw as VehicleConfig;
  return { ...config, battery_range: config.battery_range ?? config.range };
}

/** Set up enough to show: the battery is the one entity every view of a car reads. */
export function isVehicleConfigured(config: VehicleConfig): boolean {
  return Boolean(config.battery_level);
}

export type VehicleControlSlot = "lock" | "climate" | "charge";

export interface VehicleControl {
  slot: VehicleControlSlot;
  entityId: string;
  control: TileControl;
}

const domainOf = (entityId: string) => entityId.split(".", 1)[0];

/**
 * The entities of a car that take commands, whatever `allow_control` says:
 * the lock when `locked` is a `lock.*`, the air conditioning when
 * `climate_state` is a `climate.*`, charging when `charge_switch_entity` is a
 * `switch.*` or `input_boolean.*`. A sensor or binary_sensor in one of those
 * slots is a reading and stays one.
 */
function controllable(config: VehicleConfig): VehicleControl[] {
  const out: VehicleControl[] = [];
  const id = (value: unknown) => (typeof value === "string" && value.includes(".") ? value : null);
  const locked = id(config.locked);
  if (locked && domainOf(locked) === "lock") out.push({ slot: "lock", entityId: locked, control: "lock" });
  const climate = id(config.climate_state);
  if (climate && domainOf(climate) === "climate") out.push({ slot: "climate", entityId: climate, control: "power" });
  const charge = id(config.charge_switch_entity);
  if (charge && ["switch", "input_boolean"].includes(domainOf(charge))) {
    out.push({ slot: "charge", entityId: charge, control: "toggle" });
  }
  return out;
}

/** What a screen may control on this car: nothing unless `allow_control` is `true`. */
export function vehicleControls(config: VehicleConfig): VehicleControl[] {
  return config.allow_control === true ? controllable(config) : [];
}

/**
 * Every control entity of the family's cars → whether a command to it is
 * allowed. An entity two cars name is allowed only when both allow control.
 * Rows are `vehicles` rows (only `config` is read), of the session's family.
 */
export function vehicleControlEntityIds(vehicles: readonly { config?: unknown }[]): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const row of vehicles) {
    const config = normaliseVehicleConfig(row?.config);
    const allowed = config.allow_control === true;
    for (const { entityId } of controllable(config)) {
      map.set(entityId, (map.get(entityId) ?? true) && allowed);
    }
  }
  return map;
}

/** The domains a car's control entity can be in (see `controllable`). */
const CONTROL_DOMAINS: ReadonlySet<string> = new Set(["lock", "climate", "switch", "input_boolean"]);

/** Home Assistant's targets that name no entity, but can reach one. */
const BROAD_TARGETS = ["area_id", "device_id", "floor_id", "label_id"] as const;

export interface ServiceCallTargets {
  /** Every entity id the call names, at the top or under `target`. */
  entityIds: string[];
  /**
   * The call reaches entities it does not name: `entity_id: "all"`, an area, a
   * device, a floor, a label, or an entity_id that is not a string or a list
   * of strings. Whether a car is among them cannot be told here.
   */
  broad: boolean;
}

/** What a service call's payload (`service_data` with `entity_id` merged in) is aimed at. */
export function serviceCallTargets(payload: Record<string, unknown>): ServiceCallTargets {
  const entityIds: string[] = [];
  let broad = false;
  const read = (scope: unknown) => {
    if (typeof scope !== "object" || scope === null) return;
    const s = scope as Record<string, unknown>;
    const ids = s.entity_id;
    if (typeof ids === "string") entityIds.push(...ids.split(",").map((id) => id.trim()));
    else if (Array.isArray(ids) && ids.every((id) => typeof id === "string")) entityIds.push(...ids);
    else if (ids !== undefined && ids !== null) broad = true;
    if (BROAD_TARGETS.some((key) => s[key] !== undefined && s[key] !== null)) broad = true;
  };
  read(payload);
  read(payload.target);
  if (entityIds.some((id) => id.toLowerCase() === "all")) broad = true;
  return { entityIds, broad };
}

/** Does this call need the family's cars read to decide it? Only when it could reach a control entity. */
export function mayReachVehicleControl(targets: ServiceCallTargets): boolean {
  return targets.broad || targets.entityIds.some((id) => CONTROL_DOMAINS.has(id.split(".", 1)[0]));
}

/**
 * Is a call with these targets refused, given the family's cars
 * (`vehicleControlEntityIds`)? Refused when it names a control entity of a car
 * with control off, or reaches entities it does not name while any car of
 * the family has control off.
 */
export function vehicleCommandRefused(targets: ServiceCallTargets, controls: ReadonlyMap<string, boolean>): boolean {
  if (targets.entityIds.some((id) => controls.get(id) === false)) return true;
  return targets.broad && Array.from(controls.values()).some((allowed) => !allowed);
}
