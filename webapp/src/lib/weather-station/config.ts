/**
 * The `weather_station` setting: which station, and how its sensors are
 * shown. Written only by /api/weather/station, behind the settings PIN; the
 * driver's secrets and the maker's station id are in integration_secrets
 * (store.ts). Pure.
 */

import { z } from "zod";
import { MAX_STATION_SENSORS } from "./check";

const label = z.string().trim().max(60);

export const sensorChoices = z
  .array(z.strictObject({ key: z.string().min(1).max(255), name: label.optional(), shown: z.boolean() }))
  .max(MAX_STATION_SENSORS)
  .refine((list) => new Set(list.map((s) => s.key)).size === list.length);
export type SensorChoice = z.infer<typeof sensorChoices>[number];

const setting = z.object({
  driver: z.string().min(1),
  /** The driver's config without its secrets. */
  config: z.record(z.string(), z.unknown()),
  name: label.optional(),
  sensors: sensorChoices.default([]),
});
export type StationSetting = z.infer<typeof setting>;

/** The stored setting, or null when there is none or it cannot be used. */
export const stationSetting = (value: unknown): StationSetting | null => setting.safeParse(value).data ?? null;

/** What a screen sends to try or save a station. `config` is the driver's to check. */
export const stationInput = z.strictObject({
  driver: z.string().min(1).max(40),
  config: z.record(z.string(), z.unknown()),
  /** One of the ids a try found; not for a driver with a single station. */
  stationId: z.string().min(1).max(200).optional(),
  name: label.optional(),
  sensors: sensorChoices.optional(),
});
export type StationInput = z.infer<typeof stationInput>;
