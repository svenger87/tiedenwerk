/**
 * A family's own weather station, whatever its maker: every driver answers in
 * this shape and in these units, and leaves out what its station cannot
 * measure. 0 is a value.
 *
 * A driver only asks its maker and translates the answer. Everything else is
 * shared (service.ts, store.ts): where the keys are kept, how often a station
 * is asked, which values are believed, the history, and what the screens get.
 */

/** What a station measures for the weather itself, as opposed to its extra sensors. */
export const STATION_MEASURES = [
  "temperatureC", "feelsLikeC", "dewPointC", "humidityPct", "pressureHpa", "windKmh", "gustKmh", "windDeg",
  "rainTodayMm", "rainRateMmH", "uvIndex", "solarWm2",
] as const;
export type StationMeasure = (typeof STATION_MEASURES)[number];

export interface StationSensor {
  /** Stays the same between readings. */
  key: string;
  /** What the maker calls it. */
  name?: string;
  temperatureC?: number;
  humidityPct?: number;
  batteryLow?: boolean;
}

/** `pressureHpa` is relative, at sea level. */
export interface StationReading extends Partial<Record<StationMeasure, number>> {
  /** When the station measured, ISO, UTC. Not when it was asked: a station gone quiet is told by it. */
  measuredAt: string;
  /** Greenhouse, shed, living room … */
  sensors: StationSensor[];
}

/** What the server hands every driver; one that does not need it leaves it out. */
export interface StationContext {
  familyId: string;
  now: () => number;
}

/** Why a station has no values. Plain words for a screen to translate; never the maker's own text. */
export const STATION_PROBLEMS = [
  /** The maker refused the keys. */
  "refused",
  /** No usable answer. */
  "unreachable",
  /** The service behind it (Home Assistant) is not set up in Tiedenwerk. */
  "not_connected",
  /** It answered, and nothing in it was a value. */
  "no_values",
  /** The last measurement is too old. */
  "old",
] as const;
export type StationProblem = (typeof STATION_PROBLEMS)[number];

/** Thrown by a driver; anything else it throws counts as "unreachable". */
export class StationError extends Error {
  constructor(public readonly problem: Exclude<StationProblem, "old">) {
    super(`weather station: ${problem}`);
    this.name = "StationError";
  }
}

export interface StationDriver<Config extends object> {
  id: string;
  /**
   * The fields of its config that are secrets. They are kept in
   * integration_secrets and never sent to a screen; everything else in the
   * config is. Empty when it has none.
   */
  secretFields: readonly (keyof Config & string)[];
  /** True when there is nothing to choose between: no station id is asked for or stored. */
  singleStation?: boolean;
  /**
   * How old `measuredAt` may be before the station counts as quiet; half an
   * hour when left out. Longer only for a driver that is told of changes and
   * not of measurements, where a steady value looks old.
   */
  quietAfterMs?: number;
  /** The config out of untrusted input, or null. Must not throw. */
  parseConfig(input: unknown): Config | null;
  /** The stations this config reaches. */
  find(config: Config, context: StationContext): Promise<{ id: string; name: string }[]>;
  read(config: Config, stationId: string, context: StationContext): Promise<StationReading>;
}

export type PressureTrend = "rising" | "falling" | "steady";

/** What the screens get of a station, in the family's units (`units` of the answer it is in). */
export interface StationWeather {
  /** The family's own name for it, else the maker's. */
  name?: string;
  /** True: nothing recent came, the weather service's values are shown, and no values are below. */
  quiet: boolean;
  /** When it last measured, ISO; absent when that is not known. Only when quiet. */
  quietSince?: string;
  /** Only when not quiet. */
  measuredAt?: string;
  /** The same as an age, by the server's clock. */
  ageMs?: number;
  /** One decimal. */
  temperature?: number;
  feelsLike?: number;
  dewPoint?: number;
  humidity?: number;
  windSpeed?: number;
  gustSpeed?: number;
  /** Where the wind comes from, degrees clockwise from north. */
  windDeg?: number;
  /** mm, or inches. */
  rainToday?: number;
  /** mm, or inches, per hour. */
  rainRate?: number;
  /** hPa, or inHg (pressureUnit in lib/weather-units.ts). */
  pressure?: number;
  /** Against about three hours ago; both absent without a value from then. */
  pressureTrend?: PressureTrend;
  pressureChange?: number;
  uvIndex?: number;
  solarWm2?: number;
  /** Measured since midnight; absent when the measurements have a gap. */
  today?: { low: number; high: number };
  /** The sensors the family switched on. */
  sensors: StationWeatherSensor[];
}

export interface StationWeatherSensor {
  /** For React's key and nothing else: not the maker's own id. */
  id: string;
  name?: string;
  temperature?: number;
  humidity?: number;
  batteryLow?: boolean;
}

/** Why an answer with a station's values has nothing from the weather service beside them (`missing`). */
export type ServiceMissing = "no_key" | "no_location" | "location_not_found" | "unreachable";
