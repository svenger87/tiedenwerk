/**
 * One energy model, on the shared Home Assistant reader (lib/ha/reading.ts).
 *
 * The energy page, the screensaver and the period totals each used to read
 * the same sensors their own way: one had its own unit switch, one ignored
 * units (a kW sensor read "1 W"), one turned a missing counter into 0 and
 * then into "100 % autarky". Here a reading is watts or kilowatt-hours, a
 * sensor without a reading is `null`, and a sensor that is not configured is
 * simply absent (its node is not in `nodes`).
 *
 * Sign convention (today's): a combined battery sensor is positive while
 * charging, a combined grid sensor positive while importing. `invert` flips
 * a sensor whose integration counts the other way.
 */

import { readEntity, toBaseUnit, type HaEntityLike } from "@/lib/ha/reading";
import type { EnergyConfig } from "@/types/home-assistant";

export type EnergyNode = "solar" | "battery" | "grid" | "home";

export interface LiveEnergy {
  solarW: number | null;
  /** Positive while charging. */
  batteryW: number | null;
  /** Positive while importing. */
  gridW: number | null;
  homeW: number | null;
  gridToBatteryW: number | null;
  socPct: number | null;
  nodes: Set<EnergyNode>;
}

type Lookup = { get(id: string): HaEntityLike | undefined };

export function configuredNodes(config: EnergyConfig | null | undefined): Set<EnergyNode> {
  const nodes = new Set<EnergyNode>();
  if (!config) return nodes;
  if (config.solar_power) nodes.add("solar");
  if (config.battery_power || config.battery_charge_power || config.battery_discharge_power || config.battery_soc) {
    nodes.add("battery");
  }
  if (config.grid_power || config.grid_import_power || config.grid_export_power) nodes.add("grid");
  // The house is drawn when its own sensor is set, or when there is anything
  // else for it to be the balance of.
  if (config.home_consumption || nodes.size > 0) nodes.add("home");
  return nodes;
}

/** A power reading in watts, whatever unit the sensor reports it in; null without a reading. */
export function readPowerW(entity: HaEntityLike | undefined): number | null {
  const r = readEntity(entity);
  if (r.kind !== "number" || typeof r.value !== "number") return null;
  // Home Assistant's power units are case-sensitive and the shared table is
  // not: mW is milli, which it would read as mega.
  if (r.unit === "mW") return r.value / 1000;
  if (!r.unit) return r.value;
  const base = toBaseUnit(r);
  if (base) return base.unit === "W" ? base.value : null;
  // A unit it does not know (a vendor's "watt"): the number, as before.
  return r.value;
}

/** An energy reading in kWh (Wh/kWh/MWh); a unit-less or unknown one is taken as kWh. */
export function readEnergyKWh(entity: HaEntityLike | undefined): number | null {
  return energyToKWh(readEntity(entity));
}

function energyToKWh(r: ReturnType<typeof readEntity>): number | null {
  if (r.kind !== "number" || typeof r.value !== "number") return null;
  const base = toBaseUnit(r);
  if (base) return base.unit === "Wh" ? base.value / 1000 : null;
  return r.value;
}

/** Convert a number reported in `unit` (Wh/kWh/MWh) to kWh; other or no unit: unchanged. */
export function toKWh(value: number, unit: string | null | undefined): number {
  const converted = energyToKWh({ kind: "number", value, unit: unit ?? null, deviceClass: null, changedAt: null });
  return converted ?? value;
}

export function liveEnergy(config: EnergyConfig | null | undefined, entities: Lookup): LiveEnergy {
  const c = config ?? {};
  const nodes = configuredNodes(c);
  const invert = c.invert ?? {};

  const power = (id: string | undefined, flip?: boolean): number | null => {
    const w = id ? readPowerW(entities.get(id)) : null;
    return w !== null && flip ? -w : w;
  };

  const solarW = c.solar_power ? power(c.solar_power, invert.solar_power) : null;

  // Each side from its own sensor where there is one, else from the signed
  // one; a side with neither is nothing flowing, not unknown.
  const sides = (
    signedId: string | undefined,
    flip: boolean | undefined,
    plusId: string | undefined,
    minusId: string | undefined,
  ): number | null => {
    const signed = signedId ? power(signedId, flip) : undefined;
    const side = (id: string | undefined, sign: 1 | -1): number | null => {
      if (id) return power(id);
      if (signed === undefined) return 0;
      return signed === null ? null : sign === 1 ? Math.max(signed, 0) : Math.abs(Math.min(signed, 0));
    };
    const plus = side(plusId, 1);
    const minus = side(minusId, -1);
    return plus === null || minus === null ? null : plus - minus;
  };

  const batteryW = nodes.has("battery")
    ? c.battery_power || c.battery_charge_power || c.battery_discharge_power
      ? sides(c.battery_power, invert.battery_power, c.battery_charge_power, c.battery_discharge_power)
      : null
    : null;
  const gridW = nodes.has("grid")
    ? sides(c.grid_power, invert.grid_power, c.grid_import_power, c.grid_export_power)
    : null;

  let homeW: number | null = null;
  if (c.home_consumption) {
    homeW = power(c.home_consumption, invert.home_consumption);
  } else if (nodes.has("solar") || nodes.has("grid")) {
    const solarKnown = !nodes.has("solar") || solarW !== null;
    const gridKnown = !nodes.has("grid") || gridW !== null;
    const batteryKnown = batteryW !== null || !(c.battery_power || c.battery_charge_power || c.battery_discharge_power);
    if (solarKnown && gridKnown && batteryKnown) {
      homeW = Math.max(0, (gridW ?? 0) + (solarW ?? 0) - (batteryW ?? 0));
    }
  }

  const gridToBatteryW = c.grid_to_battery_power ? power(c.grid_to_battery_power) : null;
  const soc = c.battery_soc ? readEntity(entities.get(c.battery_soc)) : null;
  const socPct = soc && soc.kind === "number" && typeof soc.value === "number" ? soc.value : null;

  return { solarW, batteryW, gridW, homeW, gridToBatteryW, socPct, nodes };
}

/** Does the house sensor count the wallbox? Yes unless the family said no. */
export function includesWallbox(config: EnergyConfig | null | undefined): boolean {
  return config?.home_includes_wallbox !== false;
}

/**
 * The house with the cars' charging power taken into account (`evW`, watts;
 * undefined or null when no car charges at a known rate). A house sensor that
 * includes the wallbox (the default) is the total as it stands, and the car
 * is only a share of it; one that does not has the car's power added on top.
 * A house worked out from the other sensors includes the car already, so it
 * is never added to.
 */
export function withWallbox(live: LiveEnergy, evW: number | null | undefined, config: EnergyConfig | null | undefined): LiveEnergy {
  if (includesWallbox(config) || !config?.home_consumption) return live;
  if (live.homeW === null || typeof evW !== "number") return live;
  return { ...live, homeW: live.homeW + evW };
}

export interface EnergyNowPart {
  key: "solar" | "home" | "battery" | "grid";
  valueW?: number;
  socPct?: number;
  direction?: "import" | "export" | "charge" | "discharge";
}

/** What is happening right now, known values only, in the order solar, home, battery, grid. */
export function energyNowParts(live: LiveEnergy): EnergyNowPart[] {
  const parts: EnergyNowPart[] = [];
  if (live.solarW !== null) parts.push({ key: "solar", valueW: live.solarW });
  if (live.homeW !== null) parts.push({ key: "home", valueW: live.homeW });
  if (live.batteryW !== null || live.socPct !== null) {
    const part: EnergyNowPart = { key: "battery" };
    if (live.batteryW !== null) {
      part.valueW = Math.abs(live.batteryW);
      if (live.batteryW !== 0) part.direction = live.batteryW < 0 ? "discharge" : "charge";
    }
    if (live.socPct !== null) part.socPct = live.socPct;
    parts.push(part);
  }
  if (live.gridW !== null) {
    const part: EnergyNowPart = { key: "grid", valueW: Math.abs(live.gridW) };
    if (live.gridW !== 0) part.direction = live.gridW < 0 ? "export" : "import";
    parts.push(part);
  }
  return parts;
}

/**
 * A period's counters, in kWh. `undefined`: the counter is not configured,
 * which counts as 0 (no battery, no export). `null`: configured, but no data,
 * which makes every figure derived from it null.
 */
export interface PeriodTotals {
  solarKWh: number | null | undefined;
  importKWh: number | null | undefined;
  exportKWh: number | null | undefined;
  batteryInKWh: number | null | undefined;
  batteryOutKWh: number | null | undefined;
  gridToBatteryKWh: number | null | undefined;
}

export interface PeriodFigures {
  consumptionKWh: number | null;
  selfConsumptionPct: number | null;
  autarkyPct: number | null;
  costImport: number | null;
  revenueExport: number | null;
  /** What the sun saved: the self-consumed share (solar - export) at the import price. */
  savings: number | null;
}

/** Unconfigured counts as 0, configured without data as null. */
const counted = (v: number | null | undefined): number | null => (v === undefined ? 0 : v);

/** Figures derived from a period's totals; a figure with an unknown input is `null`, never 0 %. */
export function periodFigures(
  t: PeriodTotals,
  prices: { import?: number | null; export?: number | null },
): PeriodFigures {
  const solar = counted(t.solarKWh);
  const imp = counted(t.importKWh);
  const exp = counted(t.exportKWh);
  const bIn = counted(t.batteryInKWh);
  const bOut = counted(t.batteryOutKWh);

  const consumptionKWh =
    solar === null || imp === null || exp === null || bIn === null || bOut === null
      ? null
      : imp + solar + bOut - exp - bIn;
  const selfConsumptionPct =
    solar === null || exp === null || solar <= 0 ? null : ((solar - exp) / solar) * 100;
  // No import counter is not "nothing imported": without the grid there is
  // no autarky to speak of, so it is unknown rather than 100 %.
  const autarkyPct =
    t.importKWh === undefined || consumptionKWh === null || imp === null || consumptionKWh <= 0
      ? null
      : ((consumptionKWh - imp) / consumptionKWh) * 100;

  const pImport = prices.import ?? null;
  const pExport = prices.export ?? null;
  const costImport = pImport === null || imp === null ? null : pImport * imp;
  const revenueExport = pExport === null || exp === null ? null : pExport * exp;
  const savings = pImport === null || solar === null || exp === null ? null : (solar - exp) * pImport;

  return { consumptionKWh, selfConsumptionPct, autarkyPct, costImport, revenueExport, savings };
}
