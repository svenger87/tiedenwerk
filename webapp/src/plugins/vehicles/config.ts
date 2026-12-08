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
import { VEHICLE_ENTITY_KEYS, type VehicleEntityConfig } from "./readings";

export interface VehicleConfig extends VehicleEntityConfig {
  /** @deprecated Use `battery_range`. Still read, for generic configs written before 1.8. */
  range?: string;
  /** Lock, climate and charging may be controlled from the family's screens. Absent = off. */
  allow_control?: boolean;
  show_on_screensaver?: boolean;
  /**
   * @deprecated No screen reads or sets it any more. Kept so stored configs
   * that carry it keep the value, unchanged, through a save.
   */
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
 * The domains whose entities take commands. Any entity a car's config names in
 * one of these is guarded by the server while the car's control is off — the
 * three control slots, and also a trunk or frunk `cover.*`, a charge-limit
 * `number.*`, a `button.*` or `select.*` (owner decision: the server refuses
 * car commands while control is off). What the card offers as controls stays
 * `vehicleControls`, the three slots.
 *
 * The same set decides which entities of the car's own Home Assistant
 * device(s) are refused (`vehicleRefusingCommand` with the entity registry):
 * a car integration puts its horn button, sentry switch, charge-port cover,
 * seat-heater selects, defrost and firmware `update` on the car's device
 * whether the config names them or not. Every Home Assistant domain that acts
 * on a device is here, except:
 * - `light`: a light never waits on the cars (no car integration exposes
 *   one; a call to a light never reads the cars);
 * - `fan`, `vacuum`: no car integration we know acts on the car through one,
 *   and every fan or vacuum tap would read the cars;
 * - `scene`, `script`, `automation`: the household's own definitions, an
 *   accepted gap (owner, 2026-12-07), never on a device;
 * - `counter`, `timer`, `input_datetime`: helpers, never on a device;
 * - `camera`: on/off of a stream, not a command to the car.
 */
const COMMANDABLE_DOMAINS: ReadonlySet<string> = new Set([
  "lock", "climate", "switch", "input_boolean", "cover", "number", "button", "select",
  // Tesla Fleet and Teslemetry put the car's media player on the car: its
  // volume while driving is a command to the car.
  "media_player",
  "input_number", "input_select", "input_button",
  "update", "text", "input_text", "siren", "valve", "water_heater", "humidifier",
  "lawn_mower", "remote", "alarm_control_panel",
  "date", "time", "datetime",
]);

/** Is this (canonical) entity id in a domain that takes commands? */
const isCommandable = (id: string) => id.includes(".") && COMMANDABLE_DOMAINS.has(domainOf(id));

/**
 * Python's `str.strip()` set beyond JavaScript's `trim()`: the information
 * separators U+001C–U+001F and NEL U+0085. Home Assistant strips each part of
 * an entity list with Python's `strip()`, so `"\u001clock.car"` reaches
 * `lock.car` there; it has to here too.
 */
const PY_SPACE = /[\s\u001c-\u001f\u0085]/;

/**
 * Python's `strip()`, walked from both ends: a regex ending in `[…]+$` retries
 * a long inner run of spaces from every start position (quadratic), and the
 * payload is the caller's.
 */
function pyStrip(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && PY_SPACE.test(value[start])) start++;
  while (end > start && PY_SPACE.test(value[end - 1])) end--;
  return value.slice(start, end);
}

/** As Home Assistant reads an entity id (cv.entity_id strips and lowercases): stripped, lower case. */
const canonical = (id: string) => pyStrip(id).toLowerCase();

/** C0 and C1 control characters, U+0000–U+001F and U+007F–U+009F. */
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * Does any string in the payload, value or object key, at any depth, hold a
 * control character? No screen or assistant sends one; Home Assistant strips
 * some of them from entity ids, so they are a way to spell an id the guard
 * would not recognise. A call holding one is refused outright.
 */
export function payloadHasControlCharacter(payload: unknown): boolean {
  const walk = (value: unknown, depth: number): boolean => {
    if (typeof value === "string") return CONTROL_CHARACTER.test(value);
    if (typeof value !== "object" || value === null || depth > MAX_DEPTH) return false;
    if (Array.isArray(value)) return value.some((item) => walk(item, depth + 1));
    return Object.entries(value).some(([key, item]) => CONTROL_CHARACTER.test(key) || walk(item, depth + 1));
  };
  return walk(payload, 0);
}

/**
 * Every commandable entity of the family's cars, keyed as Home Assistant reads
 * it → whether a command to it is allowed. An entity two cars name is allowed
 * only when both allow control. Rows are `vehicles` rows (only `config` is
 * read), of the session's family.
 */
export function vehicleControlEntityIds(vehicles: readonly { config?: unknown }[]): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const row of vehicles) {
    const config = normaliseVehicleConfig(row?.config);
    const allowed = config.allow_control === true;
    const named = [...VEHICLE_ENTITY_KEYS.map((k) => config[k]), config.range];
    for (const value of named) {
      if (typeof value !== "string") continue;
      const id = canonical(value);
      if (!id.includes(".") || !COMMANDABLE_DOMAINS.has(domainOf(id))) continue;
      map.set(id, (map.get(id) ?? true) && allowed);
    }
  }
  return map;
}

/**
 * The entities the server guards on this one car, as a sorted list: what
 * `vehicleControlEntityIds` holds for it. Changing this set (adding,
 * removing or repointing one) or deleting a car that has one changes what the
 * server refuses, so it needs the settings PIN (app/api/vehicles).
 */
export function guardedEntityIds(config: unknown): string[] {
  return Array.from(vehicleControlEntityIds([{ config }]).keys()).sort();
}

/**
 * The entities that decide which Home Assistant devices are this car
 * (`CAR_DEVICE_KEYS`, `CHARGE_DEVICE_KEYS`, read by `vehicleDeviceIds`), as
 * `key=id` lines, canonical. A sensor among them takes no command itself, but
 * repointing or removing it can take the car's horn and doors out of the
 * guard, so it is part of what the guard depends on.
 */
function deviceKeyLines(config: VehicleConfig): string[] {
  const out: string[] = [];
  for (const key of [...CAR_DEVICE_KEYS, ...CHARGE_DEVICE_KEYS]) {
    const value = config[key];
    if (typeof value === "string" && canonical(value) !== "") out.push(`${key}=${canonical(value)}`);
  }
  return out;
}

/**
 * Would replacing `before` with `after` change what the server guards or lets
 * through on this car? `allow_control`, the guarded entities, or any entity
 * that decides the car's device — added, removed or repointed, whatever its
 * domain.
 */
export function vehicleGuardChanges(before: unknown, after: unknown): boolean {
  const was = normaliseVehicleConfig(before);
  const now = normaliseVehicleConfig(after);
  if ((was.allow_control === true) !== (now.allow_control === true)) return true;
  if (guardedEntityIds(was).join("\n") !== guardedEntityIds(now).join("\n")) return true;
  return deviceKeyLines(was).join("\n") !== deviceKeyLines(now).join("\n");
}

/**
 * Does this car hold any guard — a guarded entity, or an entity that decides
 * its device? Deleting such a car takes the guard with it (app/api/vehicles).
 */
export function vehicleHoldsGuard(config: unknown): boolean {
  const normalised = normaliseVehicleConfig(config);
  return guardedEntityIds(normalised).length > 0 || deviceKeyLines(normalised).length > 0;
}

/** Home Assistant's targets that name no entity, but can reach one. */
const BROAD_TARGETS: ReadonlySet<string> = new Set(["area_id", "device_id", "floor_id", "label_id"]);

/** Bounds the scan of a payload; a screen's service_data is a few keys deep. */
const MAX_DEPTH = 32;

export interface ServiceCallReach {
  /**
   * Every string in the payload that could be an entity id — each string
   * value and each object key, anywhere in it, comma lists split — trimmed
   * and lowercased as Home Assistant would read it. Entity ids hide under
   * keys other than `entity_id` (`scene.apply`'s `entities` map,
   * `scene.create`'s `snapshot_entities`, a script's variables), so the
   * whole payload is read, not only the target.
   */
  ids: string[];
  /**
   * The call reaches entities it does not name: `entity_id: "all"`, an area,
   * a device, a floor, a label, or an old-style `group.*`. Whether a car is among them cannot be told.
   */
  broad: boolean;
}

/** What a service call's payload (`service_data` with `entity_id` merged in) could reach. */
export function serviceCallReach(payload: unknown): ServiceCallReach {
  const ids: string[] = [];
  let broad = false;
  const strings = (value: string) => {
    for (const part of value.split(",")) {
      const id = canonical(part);
      if (id) ids.push(id);
    }
  };
  const walk = (value: unknown, depth: number) => {
    if (typeof value === "string") return strings(value);
    if (typeof value !== "object" || value === null) return;
    // Deeper than any real payload: assume the worst.
    if (depth > MAX_DEPTH) {
      broad = true;
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
      return;
    }
    for (const [key, item] of Object.entries(value)) {
      strings(key);
      if (BROAD_TARGETS.has(key) && item !== undefined && item !== null) broad = true;
      walk(item, depth + 1);
    }
  };
  walk(payload, 0);
  if (ids.includes("all")) broad = true;
  // An old-style group (`group.*`) is expanded by Home Assistant itself: a
  // command to it reaches its members, which cannot be seen from here, so it
  // counts as reaching unnamed entities, like an area.
  if (ids.some((id) => domainOf(id) === "group")) broad = true;
  return { ids, broad };
}

/** Does this call need the family's cars read to decide it? Only when it could reach a commandable domain. */
export function mayReachVehicleControl(reach: ServiceCallReach): boolean {
  return reach.broad || reach.ids.some(isCommandable);
}

/**
 * Is a call that reaches this refused, given the family's cars
 * (`vehicleControlEntityIds`)? Refused when it names a car's commandable
 * entity while that car's control is off.
 *
 * Deliberately also refused: a call aimed at an area, a device, a floor, a
 * label, "all" or a group while a car of the family with control off names a
 * guarded entity. Such a call can reach the car without naming it, and no
 * screen sends one — the cost of refusing is nil, the cost of not refusing is
 * an unlocked car. A car with control off that names only sensors (its device
 * guarded, no entity) refuses such a call too, in `vehicleRefusingCommand`.
 */
export function vehicleCommandRefused(reach: ServiceCallReach, controls: ReadonlyMap<string, boolean>): boolean {
  if (reach.ids.some((id) => controls.get(id) === false)) return true;
  return reach.broad && Array.from(controls.values()).some((allowed) => !allowed);
}

/** One entity as the registry has it: its device and the integration (`platform`) that made it. */
export interface RegistryEntry {
  device: string;
  platform: string | null;
}

/**
 * Entity id → its registry entry (lib/vehicles/device-registry.ts), keys
 * canonical. Entities without a device are absent.
 */
export type EntityDevices = ReadonlyMap<string, RegistryEntry>;

/**
 * The config keys whose entity is part of the car's body: lock, climate,
 * doors, windows, trunk, frunk and the tyres. Their Home Assistant device is
 * the car (unless a charger's integration made it, `NOT_A_CAR_PLATFORMS`).
 * Temperatures and the location are never read for the device (the house's
 * sensors, a phone, a person).
 */
const CAR_DEVICE_KEYS = [
  "locked", "climate_state", "doors", "windows", "trunk", "frunk",
  "tire_pressure_fl", "tire_pressure_fr", "tire_pressure_rl", "tire_pressure_rr",
] as const satisfies readonly (keyof VehicleConfig)[];

/**
 * The odometer, the range, the battery and the charging keys. Their entity is
 * the car's on one car and a wallbox's, evcc's (which reports the connected
 * car's range and odometer too), a Shelly's or a home battery's on the next.
 * They bring in their device when the integration that made it is the body's
 * (`CAR_DEVICE_KEYS`) — a car integration that puts charging on a second
 * device keeps it guarded — or a known car integration
 * (`CAR_INTEGRATION_PLATFORMS`), whatever the body came from (tyres from BLE
 * sensors and doors from MQTT beside a Renault keep the Renault guarded). This fails closed: a Tesla whose
 * charge key points at a Powerwall on the same account guards the Powerwall
 * too. The entity itself is guarded either way (`vehicleControlEntityIds`).
 */
const CHARGE_DEVICE_KEYS = [
  "odometer", "battery_range",
  "battery_level", "charging_state", "plugged_in", "charge_limit", "time_to_full_charge",
  "charge_energy_added", "charger_power", "charging_rate", "state",
] as const satisfies readonly (keyof VehicleConfig)[];

/** Home Assistant integrations (registry `platform`) that model cars. */
export const CAR_INTEGRATION_PLATFORMS: ReadonlySet<string> = new Set([
  "tesla_fleet", "teslemetry", "tesla_custom", "tessie",
  "kia_uvo", "hyundai_kia_connect",
  "bmw_connected_drive", "mbapi2020",
  "volkswagencarnet", "volkswagen_we_connect_id", "myskoda", "skodaconnect", "audiconnect",
  "renault", "polestar_api", "ford", "fordpass", "toyota", "nissan_leaf", "mazda", "subaru",
  "volvo", "volvooncall", "smart", "mg_saic", "byd",
  "porscheconnect", "rivian", "stellantis_vehicles", "jlrincontrol",
]);

/**
 * Chargers, energy managers and home batteries: whatever key of a car names
 * one of their entities, their device is never the car's.
 */
export const NOT_A_CAR_PLATFORMS: ReadonlySet<string> = new Set([
  "evcc_intg", "tesla_wall_connector", "wallbox", "zendure_ha", "ocpp", "goecharger",
  "easee", "openwb", "keba", "shelly", "powerwall",
  "zaptec", "ohme", "myenergi", "alfen", "openevse", "hypervolt",
]);

/**
 * The Home Assistant devices that are this car: those of its body
 * (`CAR_DEVICE_KEYS`), and those of its other keys (`CHARGE_DEVICE_KEYS`)
 * already among them, made by the body's integration, or made by a car
 * integration. Never a charger's or an energy
 * manager's (`NOT_A_CAR_PLATFORMS`).
 */
export function vehicleDeviceIds(config: unknown, devices: EntityDevices): Set<string> {
  const normalised = normaliseVehicleConfig(config);
  const out = new Set<string>();
  const entryOf = (value: unknown) => {
    const entry = typeof value === "string" ? devices.get(canonical(value)) : undefined;
    return entry && !(entry.platform && NOT_A_CAR_PLATFORMS.has(entry.platform)) ? entry : undefined;
  };
  const bodyPlatforms = new Set<string>();
  for (const key of CAR_DEVICE_KEYS) {
    const entry = entryOf(normalised[key]);
    if (!entry) continue;
    out.add(entry.device);
    if (entry.platform) bodyPlatforms.add(entry.platform);
  }
  // Read against the body's devices only, so the order of the keys never matters.
  const body = new Set(out);
  for (const key of CHARGE_DEVICE_KEYS) {
    const entry = entryOf(normalised[key]);
    if (!entry) continue;
    const platform = entry.platform;
    if (
      body.has(entry.device) ||
      (platform !== null && bodyPlatforms.has(platform)) ||
      (platform !== null && CAR_INTEGRATION_PLATFORMS.has(platform))
    ) {
      out.add(entry.device);
    }
  }
  return out;
}

/**
 * The car that refuses this call (`vehicleCommandRefused`, one car at a
 * time), so the refusal can say which; null when none does.
 *
 * A call reaching entities it does not name (`ServiceCallReach.broad`) is
 * refused by any car with control off that holds a guard
 * (`vehicleHoldsGuard`), registry or not.
 *
 * With the entity registry (`devices`), a car with control off also refuses
 * a command to any entity of its own Home Assistant device(s)
 * (`vehicleDeviceIds`) in a commandable domain, named in its config or not.
 * Without it (not read, or Home Assistant not answering), only the entities
 * the config names are guarded: never everything opened, never everything
 * blocked.
 */
export function vehicleRefusingCommand<T extends { config?: unknown }>(
  reach: ServiceCallReach,
  vehicles: readonly T[],
  devices?: EntityDevices | null,
): T | null {
  for (const row of vehicles) {
    if (vehicleCommandRefused(reach, vehicleControlEntityIds([row]))) return row;
  }
  // A call aimed at an area, a device, a floor, a label, "all" or a group
  // names nothing to look up, here or in the registry. A car that names only
  // sensors has no guarded entity for `vehicleCommandRefused` to see, yet its
  // device is guarded; so such a call is refused while any car with control
  // off holds a guard, whether the registry can be read or not.
  if (reach.broad) {
    for (const row of vehicles) {
      if (normaliseVehicleConfig(row?.config).allow_control !== true && vehicleHoldsGuard(row?.config)) return row;
    }
  }
  if (!devices) return null;
  const targets = reach.ids.filter(isCommandable);
  if (targets.length === 0) return null;
  for (const row of vehicles) {
    if (normaliseVehicleConfig(row?.config).allow_control === true) continue;
    const own = vehicleDeviceIds(row?.config, devices);
    if (own.size === 0) continue;
    if (targets.some((id) => own.has(devices.get(id)?.device ?? ""))) return row;
  }
  return null;
}
