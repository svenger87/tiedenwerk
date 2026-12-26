/**
 * One way to read a car, for every driver.
 *
 * Both Tesla cards used to resolve their own entities inline — the detail card
 * and the dashboard widget each had a copy of `getVal`, `getState` and the
 * charging test. They drifted, which is how the charge-ETA bug came to exist in
 * one of them and not the other, and it is why the generic driver ended up with
 * a third, thinner reading of the same ideas.
 *
 * The config keys below are deliberately the Tesla driver's, because every
 * other vendor's integration exposes the same handful of things under different
 * entity names. A driver's job is to say which entity fills which slot; reading
 * them is not driver-specific work.
 */

import { toBaseUnit } from "@/lib/ha/reading";
import {
  readNumber,
  readState,
  isCharging as stateIsCharging,
  isPluggedIn as stateIsPluggedIn,
  isLocked,
  isOpen,
  isOnline as stateIsOnline,
  type HaEntityLike,
  type Reading,
} from "./entity-read";
import { minutesToFullCharge } from "./charge-eta";

/** Entity ids, one per thing a car can tell you. All optional. */
export interface VehicleEntityConfig {
  battery_level?: string;
  battery_range?: string;
  charging_rate?: string;
  charger_power?: string;
  charging_state?: string;
  plugged_in?: string;
  charge_limit?: string;
  time_to_full_charge?: string;
  charge_energy_added?: string;
  inside_temperature?: string;
  outside_temperature?: string;
  climate_state?: string;
  locked?: string;
  windows?: string;
  doors?: string;
  trunk?: string;
  frunk?: string;
  tire_pressure_fl?: string;
  tire_pressure_fr?: string;
  tire_pressure_rl?: string;
  tire_pressure_rr?: string;
  odometer?: string;
  location?: string;
  state?: string;
  /**
   * A `switch.*` or `input_boolean.*` that starts and stops charging. Read like
   * every other entity; it is only a control when the car allows control
   * (config.ts, `vehicleControls`).
   */
  charge_switch_entity?: string;
}

/** Every key above, in one place, so the fetch list cannot drift from the reads. */
export const VEHICLE_ENTITY_KEYS = [
  "battery_level", "battery_range", "charging_rate", "charger_power",
  "charging_state", "plugged_in", "charge_limit", "time_to_full_charge",
  "charge_energy_added", "inside_temperature", "outside_temperature",
  "climate_state", "locked", "windows", "doors", "trunk", "frunk",
  "tire_pressure_fl", "tire_pressure_fr", "tire_pressure_rl", "tire_pressure_rr",
  "odometer", "location", "state", "charge_switch_entity",
] as const satisfies readonly (keyof VehicleEntityConfig)[];

/** The entity ids this config actually names, deduplicated. */
export function vehicleEntityIds(config: VehicleEntityConfig | undefined): string[] {
  if (!config) return [];
  const ids = VEHICLE_ENTITY_KEYS.map((k) => config[k]).filter(
    (id): id is string => typeof id === "string" && id.length > 0,
  );
  return Array.from(new Set(ids));
}

export interface VehicleReadings {
  /** Numbers, each carrying the unit its entity reported. `null` = no reading. */
  battery: Reading | null;
  range: Reading | null;
  /** Charging power — `charging_rate` if set, otherwise `charger_power`. */
  power: Reading | null;
  chargeLimit: Reading | null;
  energyAdded: Reading | null;
  insideTemp: Reading | null;
  outsideTemp: Reading | null;
  odometer: Reading | null;
  tyres: {
    fl: Reading | null;
    fr: Reading | null;
    rl: Reading | null;
    rr: Reading | null;
  };

  /** Minutes until the charge completes; 0 when unknown. See charge-eta.ts. */
  minutesToFull: number;

  /** Booleans, `null` when the entity is absent or unreadable. */
  charging: boolean;
  pluggedIn: boolean | null;
  locked: boolean | null;
  doorsOpen: boolean | null;
  windowsOpen: boolean | null;
  trunkOpen: boolean | null;
  frunkOpen: boolean | null;
  online: boolean | null;

  /** Raw lowercased states, for drivers that want to label them. */
  chargingState: string | null;
  /** The plug entity's state, `null` when there is none or it reports nothing. */
  plugState: string | null;
  climateState: string | null;
  locationState: string | null;
  vehicleState: string | null;
}

type EntityLookup = {
  get(id: string): HaEntityLike | undefined;
};

/**
 * Resolve a config plus a bag of entities into everything the cards render.
 *
 * `now` is injectable for the charge ETA, which counts down to a timestamp.
 */
export function readVehicle(
  config: VehicleEntityConfig | undefined,
  entities: EntityLookup,
  now: number = Date.now(),
): VehicleReadings {
  const at = (id: string | undefined): HaEntityLike | undefined =>
    id ? entities.get(id) : undefined;
  const num = (id: string | undefined) => readNumber(at(id));

  // charging_rate is the Tesla driver's original key; charger_power is what the
  // settings form offers as the alternative. Either fills the same slot.
  const power = num(config?.charging_rate) ?? num(config?.charger_power);
  const chargingState = readState(at(config?.charging_state));

  return {
    battery: num(config?.battery_level),
    range: num(config?.battery_range),
    power,
    chargeLimit: num(config?.charge_limit),
    energyAdded: num(config?.charge_energy_added),
    insideTemp: num(config?.inside_temperature),
    outsideTemp: num(config?.outside_temperature),
    odometer: num(config?.odometer),
    tyres: {
      fl: num(config?.tire_pressure_fl),
      fr: num(config?.tire_pressure_fr),
      rl: num(config?.tire_pressure_rl),
      rr: num(config?.tire_pressure_rr),
    },

    minutesToFull: minutesToFullCharge(at(config?.time_to_full_charge), now),

    charging: stateIsCharging(chargingState, power?.value ?? null),
    pluggedIn: config?.plugged_in
      ? stateIsPluggedIn(readState(at(config.plugged_in)))
      : null,
    locked: isLocked(at(config?.locked)),
    doorsOpen: isOpen(at(config?.doors)),
    windowsOpen: isOpen(at(config?.windows)),
    trunkOpen: isOpen(at(config?.trunk)),
    frunkOpen: isOpen(at(config?.frunk)),
    online: stateIsOnline(readState(at(config?.state))),

    chargingState,
    plugState: readState(at(config?.plugged_in)),
    climateState: readState(at(config?.climate_state)),
    locationState: readState(at(config?.location)),
    vehicleState: readState(at(config?.state)),
  };
}

/** Tesla charging states that can only happen with a cable in the car. */
const PLUGGED_STATES = new Set(["starting", "charging", "stopped", "complete", "no_power"]);

/**
 * Is the car plugged in — `null` when nothing says.
 *
 * Read from the plug entity when the config names one. Every Tesla config
 * written so far names none, so then the Tesla charging state answers:
 * "disconnected" is unplugged, the states that need a cable are plugged in.
 * Anything else — a binary charging sensor's "off", another vendor's free
 * text — says nothing about the cable, and is unknown rather than a guess.
 *
 * Kept out of `readVehicle`: the assistant's `plugged_in`
 * (lib/vehicles/status.ts) reads the plug entity alone, and stays so.
 */
export function pluggedInOf(config: VehicleEntityConfig, r: VehicleReadings): boolean | null {
  if (config.plugged_in) return r.plugState === null ? null : r.pluggedIn;
  if (r.chargingState === "disconnected") return false;
  if (r.chargingState !== null && PLUGGED_STATES.has(r.chargingState)) return true;
  return null;
}

/** Where the car is, as a place name and never as coordinates. */
export type VehicleZone = { kind: "home" } | { kind: "away" } | { kind: "zone"; name: string };

/** "52.52,13.40", "52.52, 13.40", "-33.9 , 151.2". */
const COORDINATES = /^-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?$/;

/**
 * The zone a tracker puts the car in, or `null` for nothing to show.
 *
 * Only a `device_tracker.*` or `person.*` reports a zone. Any other entity in
 * the location slot (an address sensor, a "lat,lon" template) is not shown at
 * all — its state is a position, and a position is not something a wall
 * screen should print. A zone keeps the name and the capitals Home Assistant
 * gives it ("Arbeit", "Grandma's"); `readState` would lowercase it.
 */
export function vehicleZone(entityId: string | undefined, entity: HaEntityLike | undefined): VehicleZone | null {
  if (!entityId || !entity) return null;
  const domain = entityId.split(".", 1)[0];
  if (domain !== "device_tracker" && domain !== "person") return null;
  if (readState(entity) === null) return null;
  const state = entity.state.trim();
  const lower = state.toLowerCase();
  if (lower === "home") return { kind: "home" };
  if (lower === "not_home") return { kind: "away" };
  if (COORDINATES.test(state)) return null;
  return { kind: "zone", name: state };
}

/**
 * How full the battery is, as a colour: green above 60 %, amber above 20 %,
 * red below — and neutral when there is no reading.
 *
 * Every card used to read `battery?.value ?? 0` and colour that, so a car
 * whose battery sensor was unavailable showed a red "0%" over an empty bar: a
 * flat battery, stated as fact, where there was no reading at all.
 */
export type BatteryTone = "good" | "mid" | "low" | "unknown";

export function batteryTone(battery: Reading | null): BatteryTone {
  if (!battery) return "unknown";
  if (battery.value > 60) return "good";
  if (battery.value > 20) return "mid";
  return "low";
}

/** The text colour for a tone. Spelt out in full so Tailwind finds the classes. */
export const BATTERY_TEXT: Record<BatteryTone, string> = {
  good: "text-success-strong",
  mid: "text-warning-strong",
  low: "text-destructive",
  unknown: "text-muted-foreground",
};

/** The fill colour of the charge bar for a tone. */
export const BATTERY_FILL: Record<BatteryTone, string> = {
  good: "bg-success",
  mid: "bg-warning",
  low: "bg-destructive",
  unknown: "bg-muted-foreground/30",
};


/**
 * A car's charging power in watts, for the energy page and the assistant alike.
 * A unit-less reading is kW, the unit every car integration charges in; W, kW,
 * MW (and mW) are converted; anything else (A, V) is no power, null.
 */
export function chargingPowerW(power: { value: number; unit?: string | null } | null | undefined): number | null {
  if (!power || !Number.isFinite(power.value)) return null;
  if (!power.unit) return power.value * 1000;
  const base = toBaseUnit({ kind: "number", value: power.value, unit: power.unit, deviceClass: null, changedAt: null });
  return base && base.unit === "W" ? base.value : null;
}
