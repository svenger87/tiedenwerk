/**
 * The stations Tiedenwerk can read. A new driver is a file beside this one
 * and a line in the list; nothing else has to know it.
 */

import type { StationDriver } from "../types";
import { homeAssistantStation } from "./home-assistant";

/** A driver whose config is only known to itself: every config handed to it came out of its own parseConfig. */
export type AnyStationDriver = StationDriver<Record<string, unknown>>;

const anyDriver = <Config extends object>(driver: StationDriver<Config>) => driver as unknown as AnyStationDriver;

const DRIVERS: AnyStationDriver[] = [anyDriver(homeAssistantStation)];

export const stationDriver = (id: string): AnyStationDriver | undefined => DRIVERS.find((d) => d.id === id);
export const stationDriverIds = (): string[] => DRIVERS.map((d) => d.id);

/** For the specs: a driver with secrets, while the only real one has none. Returns how to take it out again. */
export function addStationDriver<Config extends object>(driver: StationDriver<Config>): () => void {
  const added = anyDriver(driver);
  DRIVERS.push(added);
  return () => void DRIVERS.splice(DRIVERS.indexOf(added), 1);
}
