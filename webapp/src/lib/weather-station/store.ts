/**
 * Where a family's station is kept. Server only.
 *
 * The `weather_station` setting holds what a screen may see. The driver's
 * secrets and the maker's station id (often a hardware address, which can
 * place a house on a map) are in integration_secrets, together with a
 * fingerprint of the account they were entered for. They are used only with
 * that account: a changed address never gets the old key, whatever order two
 * saves or a save and a read happen in.
 */

import { createHash } from "node:crypto";
import { z } from "zod";
import { createAdminClient } from "@/lib/db/server";
import { asJson } from "@/lib/db/json";
import { deleteSecrets, getStoredSecrets, upsertSecrets } from "@/lib/integration-secrets";
import { SETTINGS_KEYS } from "@/lib/settings-keys";
import { stationSetting, type SensorChoice, type StationInput, type StationSetting } from "./config";
import { stationDriver, type AnyStationDriver } from "./drivers";

const KEY = SETTINGS_KEYS.weatherStation;

const connection = z.object({
  account: z.string(),
  station_id: z.string(),
  fields: z.record(z.string(), z.unknown()),
});
type Connection = z.infer<typeof connection>;

/** A station ready to be asked. */
export interface StationConnection {
  driver: AnyStationDriver;
  /** With its secrets. */
  config: Record<string, unknown>;
  stationId: string;
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)]));
}

/** Stands for a driver and its config without secrets, in whatever order the database gives its keys back. */
export const stationAccount = (driver: string, config: unknown): string =>
  createHash("sha256").update(JSON.stringify([driver, sorted(config)])).digest("hex");

function splitConfig(driver: AnyStationDriver, config: Record<string, unknown>) {
  const open: Record<string, unknown> = {};
  const secret: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) (driver.secretFields.includes(key) ? secret : open)[key] = value;
  return { open, secret };
}

const keepsConnection = (driver: AnyStationDriver) => driver.secretFields.length > 0 || !driver.singleStation;

/** Throws when the database does not answer. */
export async function loadStationSetting(familyId: string): Promise<StationSetting | null> {
  const { data, error } = await createAdminClient()
    .from("settings")
    .select("value")
    .eq("family_id", familyId)
    .eq("key", KEY)
    .maybeSingle();
  if (error) throw new Error(`could not read the weather station setting: ${error.message}`);
  return stationSetting(data?.value);
}

async function loadConnection(familyId: string): Promise<Connection | null> {
  return connection.safeParse((await getStoredSecrets(familyId, KEY))?.connection).data ?? null;
}

/** The stored station with its secrets; null when it cannot be asked as it is stored (after a restore, say). */
export async function stationConnection(familyId: string, setting: StationSetting): Promise<StationConnection | null> {
  const driver = stationDriver(setting.driver);
  if (!driver) return null;
  const stored = keepsConnection(driver) ? await loadConnection(familyId) : null;
  if (keepsConnection(driver) && stored?.account !== stationAccount(driver.id, setting.config)) return null;
  const config = driver.parseConfig({ ...setting.config, ...stored?.fields });
  return config && { driver, config, stationId: stored?.station_id ?? "" };
}

export type InputProblem = "invalid_request" | "secret_needed";

/**
 * What a screen sent, as a station to ask. Secrets it left out are taken from
 * the stored ones, but only for the same account, and never mixed: one typed
 * anew means all are.
 */
export async function connectionFromInput(
  familyId: string, input: StationInput,
): Promise<{ station: StationConnection; open: Record<string, unknown> } | InputProblem> {
  const driver = stationDriver(input.driver);
  if (!driver) return "invalid_request";
  const { open, secret } = splitConfig(driver, input.config);
  const typed = Object.values(secret).some((v) => v !== undefined && v !== null && v !== "");
  let config = typed || driver.secretFields.length === 0 ? driver.parseConfig(input.config) : null;
  let stationId = input.stationId ?? "";
  if (keepsConnection(driver) && !typed) {
    const stored = await loadConnection(familyId);
    const setting = await loadStationSetting(familyId);
    // Compared the way it was stored: as the driver itself writes the config.
    const candidate = stored && driver.parseConfig({ ...open, ...stored.fields });
    const same = candidate && setting?.driver === driver.id &&
      stored.account === stationAccount(driver.id, splitConfig(driver, candidate).open);
    if (same) {
      config = candidate;
      stationId ||= stored.station_id;
    } else if (driver.secretFields.length > 0) return "secret_needed";
  }
  if (!config) return "invalid_request";
  return { station: { driver, config, stationId }, open: splitConfig(driver, config).open };
}

/** Writes the setting, then the connection: between the two the station is silent, never asked with the wrong key. */
export async function saveStation(
  familyId: string, station: StationConnection, about: { name?: string; sensors: SensorChoice[] },
): Promise<void> {
  const { driver, config, stationId } = station;
  const { open, secret } = splitConfig(driver, config);
  const value: StationSetting = { driver: driver.id, config: open, ...(about.name ? { name: about.name } : {}), sensors: about.sensors };
  const { error } = await createAdminClient()
    .from("settings")
    .upsert(
      { family_id: familyId, key: KEY, value: asJson(value), updated_at: new Date().toISOString() },
      { onConflict: "family_id,key" },
    );
  if (error) throw new Error(`could not save the weather station: ${error.message}`);
  if (keepsConnection(driver)) {
    await upsertSecrets(familyId, KEY, {
      connection: { account: stationAccount(driver.id, open), station_id: stationId, fields: secret } satisfies Connection,
    });
  } else await deleteSecrets(familyId, KEY);
}

/** The secrets first: should the rest fail, no key is left behind. */
export async function removeStation(familyId: string): Promise<void> {
  await deleteSecrets(familyId, KEY);
  const { error } = await createAdminClient().from("settings").delete().eq("family_id", familyId).eq("key", KEY);
  if (error) throw new Error(`could not remove the weather station: ${error.message}`);
}
