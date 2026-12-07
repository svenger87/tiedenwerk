/**
 * The energy page's live figures: what the sun, the battery, the grid and the
 * house are doing right now, read from the sensors the family configured.
 *
 * Three things went wrong here, together, in the card that used to do this
 * inline:
 *
 *   - the combined grid sensor (`grid_power`, positive for import and negative
 *     for export) is offered by the settings form, and the import/export
 *     figures fall back to it, but it was never fetched: a house set up that
 *     way read 0 W from the grid and a house figure short by whatever it drew
 *   - a configured house-consumption sensor was ignored for the live figure,
 *     which was always the balance of the others
 *   - a sensor Home Assistant reported as unavailable became 0, so an offline
 *     inverter read as a dark sky
 *
 * So: every configured sensor is fetched, a sensor without a reading is
 * `null` (the page shows a dash), and a power reported in kW is read as kW.
 */

import { readNumber, type HaEntityLike } from "@/plugins/vehicles/entity-read";
import type { EnergyConfig } from "@/types/home-assistant";

/** A power reading in watts, whatever unit the sensor reports it in; null without a reading. */
export function readPowerW(entity: HaEntityLike | undefined): number | null {
  const reading = readNumber(entity);
  if (!reading) return null;
  // Home Assistant's power units are case-sensitive: MW is mega, mW milli.
  switch (reading.unit) {
    case "kW":
    case "kw":
      return reading.value * 1000;
    case "MW":
      return reading.value * 1_000_000;
    case "mW":
      return reading.value / 1000;
    default:
      return reading.value;
  }
}

/**
 * Is there anything for the energy page to show? One answer, for the page and
 * for the navigation: they used to ask different questions (solar or the
 * combined grid sensor; solar, battery or grid import), so the energy entry
 * could appear in the menu and open on "not configured", or the other way
 * round.
 */
export function isEnergyConfigured(config: EnergyConfig | null | undefined): boolean {
  return Boolean(
    config &&
      (config.solar_power ||
        config.grid_power ||
        config.grid_import_power ||
        config.grid_export_power ||
        config.battery_power ||
        config.home_consumption ||
        config.grid_import),
  );
}

/** Every live sensor the page reads, once: the power chart's lines and the flow's figures. */
export function livePowerEntityIds(config: EnergyConfig | null | undefined): string[] {
  if (!config) return [];
  const ids = [
    config.solar_power,
    config.home_consumption,
    config.grid_power,
    config.grid_import_power,
    config.grid_export_power,
    config.battery_power,
    config.battery_charge_power,
    config.battery_discharge_power,
    config.battery_soc,
    config.grid_to_battery_power,
  ].filter((id): id is string => !!id);
  return Array.from(new Set(ids));
}

export interface LivePower {
  /** Watts. null: the sensor is configured but has no reading. */
  solar: number | null;
  /** Percent. */
  batterySoc: number | null;
  /** Watts, positive while charging. */
  battery: number | null;
  /** Watts, positive while importing. */
  grid: number | null;
  /** Watts: the configured house sensor, or the balance of the others. */
  home: number | null;
  /** Watts from the grid into the battery; undefined when not configured or without a reading. */
  gridToBattery: number | undefined;
}

type Lookup = { get(id: string): HaEntityLike | undefined };

/** The live figures. A sensor that is not configured counts as nothing flowing (0). */
export function livePower(config: EnergyConfig | null | undefined, entities: Lookup): LivePower {
  const read = (id: string | undefined): number | null => (id ? readPowerW(entities.get(id)) : 0);
  const percent = (id: string | undefined): number | null =>
    id ? (readNumber(entities.get(id))?.value ?? null) : 0;
  const c = config ?? {};

  const solar = read(c.solar_power);

  // Each side from its own sensor where there is one, else from the signed one.
  const signedBattery = read(c.battery_power);
  const charge = c.battery_charge_power
    ? read(c.battery_charge_power)
    : signedBattery === null ? null : Math.max(signedBattery, 0);
  const discharge = c.battery_discharge_power
    ? read(c.battery_discharge_power)
    : signedBattery === null ? null : Math.abs(Math.min(signedBattery, 0));
  const battery = charge === null || discharge === null ? null : charge - discharge;

  const signedGrid = read(c.grid_power);
  const gridIn = c.grid_import_power
    ? read(c.grid_import_power)
    : signedGrid === null ? null : Math.max(signedGrid, 0);
  const gridOut = c.grid_export_power
    ? read(c.grid_export_power)
    : signedGrid === null ? null : Math.abs(Math.min(signedGrid, 0));
  const grid = gridIn === null || gridOut === null ? null : gridIn - gridOut;

  const home = c.home_consumption
    ? read(c.home_consumption)
    : grid === null || solar === null || battery === null
      ? null
      : Math.max(0, grid + solar - battery);

  const gridToBattery = c.grid_to_battery_power ? (read(c.grid_to_battery_power) ?? undefined) : undefined;

  return { solar, batterySoc: percent(c.battery_soc), battery, grid, home, gridToBattery };
}
