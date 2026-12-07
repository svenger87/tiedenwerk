/**
 * The cars the screensaver shows, read from the vehicles table.
 *
 * The screensaver's car box used to read `settings.tesla_config`, the blob a
 * single Tesla was configured in before vehicles had a table of their own.
 * Migration 046 copied that blob into `vehicles` and left the original in
 * place, so the screensaver went on showing a copy nobody could edit any more:
 * a car changed or added in Settings -> Vehicles never reached it, a car other
 * than a Tesla never could, and it was always called "Tesla" with its range in
 * "km" whatever the car reported.
 *
 * Now it reads the same rows as /vehicles and the designed Home's vehicles
 * box, through the same resolver (readings.ts), and shows each car that is
 * switched on for the screensaver under its own name and units.
 */

import { readVehicle, type VehicleEntityConfig } from "./readings";
import type { HaEntityLike, Reading } from "./entity-read";

/** A vehicles row, as much of it as the screensaver needs. */
export interface ScreensaverVehicleRow {
  id: string;
  nickname: string;
  config: unknown;
}

/** One car on the screensaver: its charge, its range and whether it is charging. */
export interface ScreensaverVehicle {
  id: string;
  nickname: string;
  battery: Reading | null;
  range: Reading | null;
  power: Reading | null;
  charging: boolean;
}

/** The entities the screensaver reads, the dashboard card's set. */
const SCREENSAVER_KEYS = [
  "battery_level",
  "battery_range",
  "charging_rate",
  "charger_power",
  "charging_state",
] as const satisfies readonly (keyof VehicleEntityConfig)[];

type SaverConfig = VehicleEntityConfig & { range?: string; show_on_screensaver?: boolean };

/**
 * The row's config as the shared entity map. The generic driver's configs from
 * before 1.8 name the range `range`; it is read as `battery_range`, as that
 * driver and the designed Home's box do.
 */
function saverConfig(config: unknown): SaverConfig {
  const raw = (config && typeof config === "object" ? config : {}) as SaverConfig;
  return { ...raw, battery_range: raw.battery_range ?? raw.range };
}

/**
 * The cars switched on for the screensaver ("Show on screensaver" in the car's
 * settings), in the order they are listed. A car with no battery entity has
 * nothing to show and is left out.
 */
export function screensaverVehicleRows<T extends ScreensaverVehicleRow>(rows: readonly T[]): T[] {
  return rows.filter((row) => {
    const config = saverConfig(row.config);
    return config.show_on_screensaver === true && Boolean(config.battery_level);
  });
}

/** Every entity those cars need, once. */
export function screensaverVehicleEntityIds(rows: readonly ScreensaverVehicleRow[]): string[] {
  const ids = rows.flatMap((row) => {
    const config = saverConfig(row.config);
    return SCREENSAVER_KEYS.map((key) => config[key]);
  });
  return Array.from(new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0)));
}

/** Each car's readings. An entity Home Assistant did not report is no reading, not a zero. */
export function readScreensaverVehicles(
  rows: readonly ScreensaverVehicleRow[],
  entities: { get(id: string): HaEntityLike | undefined },
): ScreensaverVehicle[] {
  return rows.map((row) => {
    const r = readVehicle(saverConfig(row.config), entities);
    return {
      id: row.id,
      nickname: row.nickname,
      battery: r.battery,
      range: r.range,
      power: r.power,
      charging: r.charging,
    };
  });
}
