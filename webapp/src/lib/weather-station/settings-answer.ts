/** What /api/weather/station answers; types only, for the server and the settings page. */

import type { StationProblem, StationWeather } from "./types";

export interface StationSettingsSensor {
  key: string;
  shown: boolean;
  /** The family's own name for it. */
  name?: string;
  makerName?: string;
  /** In the units asked for; absent when it says nothing now. */
  temperature?: number;
  humidity?: number;
  batteryLow?: boolean;
}

/** GET, PUT and DELETE. */
export interface StationSettings {
  /** The drivers that can be chosen. */
  drivers: string[];
  station: {
    driver: string;
    /** Without its secrets. */
    config: Record<string, unknown>;
    name: string | null;
    stationId: string | null;
    /** Its keys are stored: leave them out of `config` to keep them. */
    secretsStored: boolean;
    /** Null while it has values. */
    problem: StationProblem | null;
    now: StationWeather;
    /** All of them, the switched-off ones too. */
    sensors: StationSettingsSensor[];
  } | null;
}

/** POST: what a station would say, nothing saved. */
export interface StationTry {
  stations: { id: string; name: string }[];
  /** The one that was asked; null when the family has to choose first, or the driver has only one. */
  stationId: string | null;
  /** Null when the family has to choose first. */
  now: StationWeather | null;
  sensors: StationSettingsSensor[];
}

/** The `error` of a 400 from PUT or POST. */
export type StationRefusal = StationProblem | "invalid_request" | "secret_needed" | "station_needed";
