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
      part.direction = live.batteryW < 0 ? "discharge" : "charge";
    }
    if (live.socPct !== null) part.socPct = live.socPct;
    parts.push(part);
  }
  if (live.gridW !== null) {
    parts.push({ key: "grid", valueW: Math.abs(live.gridW), direction: live.gridW < 0 ? "export" : "import" });
  }
  return parts;
}

export interface PeriodTotals {
  solarKWh: number | null;
  importKWh: number | null;
  exportKWh: number | null;
  batteryInKWh: number | null;
  batteryOutKWh: number | null;
  gridToBatteryKWh: number | null;
}

export interface PeriodFigures {
  consumptionKWh: number | null;
  selfConsumptionPct: number | null;
  autarkyPct: number | null;
  costImport: number | null;
  revenueExport: number | null;
  /** What the sun was worth: self-consumed energy at the import price, plus the export revenue. */
  savings: number | null;
}

/**
 * Figures derived from a period's totals. A figure with an unknown input is
 * `null`, never 0 %. A house without a battery (both battery counters absent)
 * has nothing flowing through one; one counter absent is unknown.
 */
export function periodFigures(
  t: PeriodTotals,
  prices: { import?: number | null; export?: number | null },
): PeriodFigures {
  const noBattery = t.batteryInKWh === null && t.batteryOutKWh === null;
  const bIn = noBattery ? 0 : t.batteryInKWh;
  const bOut = noBattery ? 0 : t.batteryOutKWh;

  const consumptionKWh =
    t.importKWh === null || t.exportKWh === null || t.solarKWh === null || bIn === null || bOut === null
      ? null
      : t.importKWh + t.solarKWh + bOut - t.exportKWh - bIn;
  const selfConsumptionPct =
    t.solarKWh === null || t.exportKWh === null || t.solarKWh <= 0
      ? null
      : ((t.solarKWh - t.exportKWh) / t.solarKWh) * 100;
  const autarkyPct =
    consumptionKWh === null || t.importKWh === null || consumptionKWh <= 0
      ? null
      : ((consumptionKWh - t.importKWh) / consumptionKWh) * 100;

  const pImport = prices.import ?? null;
  const pExport = prices.export ?? null;
  const costImport = pImport === null || t.importKWh === null ? null : pImport * t.importKWh;
  const revenueExport = pExport === null || t.exportKWh === null ? null : pExport * t.exportKWh;
  const savings =
    pImport === null || revenueExport === null || t.solarKWh === null || t.exportKWh === null
      ? null
      : (t.solarKWh - t.exportKWh) * pImport + revenueExport;

  return { consumptionKWh, selfConsumptionPct, autarkyPct, costImport, revenueExport, savings };
}
