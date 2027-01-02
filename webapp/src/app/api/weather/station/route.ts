import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/require-session";
import { requireSettingsUnlock } from "@/lib/settings-pin";
import { apiError, logApiError } from "@/lib/api-error";
import { withSettingLock } from "@/lib/setting-lock";
import { SETTINGS_KEYS } from "@/lib/settings-keys";
import { toUnitSystem, type UnitSystem } from "@/lib/weather-units";
import { stationInput, type SensorChoice } from "@/lib/weather-station/config";
import { stationDriverIds } from "@/lib/weather-station/drivers";
import { clearHistory } from "@/lib/weather-station/history";
import { sensorWeather, stationWeather } from "@/lib/weather-station/merge";
import { askStation, forgetStation, stationOutcome, toStationNow } from "@/lib/weather-station/service";
import {
  connectionFromInput, loadStationSetting, removeStation, saveStation, stationAccount, stationConnection,
} from "@/lib/weather-station/store";
import { StationError, type StationReading } from "@/lib/weather-station/types";
import type { StationRefusal, StationSettings, StationSettingsSensor, StationTry } from "@/lib/weather-station/settings-answer";

export const dynamic = "force-dynamic";

/**
 * The family's own weather station, for Settings → Weather. All of it behind
 * the settings PIN, and no answer holds a secret.
 *
 *   GET    ?units  → StationSettings: what is saved and what it says now
 *   POST   ?units  { driver, config, stationId? } → StationTry: asks without saving
 *   PUT    ?units  { driver, config, stationId?, name?, sensors? } → StationSettings:
 *                  a changed connection is asked first, and saved only if it answers
 *   DELETE         → StationSettings without a station; its history goes too
 *
 * A secret left out of `config` means the stored one, as long as the rest of
 * the config is the same; otherwise the answer is 400 `secret_needed`.
 */


const refuse = (error: StationRefusal) => NextResponse.json({ error }, { status: 400 });

/** The sensors of a reading, and the chosen ones that are missing from it, for the list in Settings. */
function sensorList(reading: StationReading | null, choices: readonly SensorChoice[], units: UnitSystem): StationSettingsSensor[] {
  const chosen = new Map(choices.map((c) => [c.key, c]));
  const listed = (reading?.sensors ?? []).map((sensor) => {
    const choice = chosen.get(sensor.key);
    chosen.delete(sensor.key);
    const { id: _id, name: _name, ...values } = sensorWeather(sensor, choice, units);
    return {
      key: sensor.key, shown: choice?.shown ?? true, ...values,
      ...(choice?.name ? { name: choice.name } : {}),
      ...(sensor.name ? { makerName: sensor.name } : {}),
    };
  });
  return [...listed, ...[...chosen.values()].map(({ key, name, shown }) => ({ key, shown, ...(name ? { name } : {}) }))];
}

async function settingsAnswer(familyId: string, units: UnitSystem): Promise<StationSettings> {
  const drivers = stationDriverIds();
  const setting = await loadStationSetting(familyId);
  if (!setting) return { drivers, station: null };
  const [outcome, connection] = await Promise.all([stationOutcome(familyId, setting), stationConnection(familyId, setting)]);
  const now = stationWeather(toStationNow(setting, outcome), units, Date.now());
  return {
    drivers,
    station: {
      driver: setting.driver,
      config: setting.config,
      name: setting.name ?? null,
      stationId: connection?.stationId || null,
      secretsStored: !!connection && connection.driver.secretFields.length > 0,
      problem: outcome.problem,
      now,
      sensors: sensorList(outcome.problem === null ? outcome.reading : null, setting.sensors, units),
    },
  };
}

async function tryStation(request: NextRequest, familyId: string, units: UnitSystem) {
  const input = stationInput.safeParse(await request.json().catch(() => null)).data;
  if (!input) return refuse("invalid_request");
  const found = await connectionFromInput(familyId, input);
  if (typeof found === "string") return refuse(found);
  const { station } = found;
  const stations = await station.driver
    .find(station.config, { familyId, now: Date.now })
    .catch((err) => (err instanceof StationError ? err.problem : ("unreachable" as const)));
  if (typeof stations === "string") return refuse(stations);
  const stationId = station.driver.singleStation ? "" : station.stationId || (stations.length === 1 ? stations[0].id : "");
  const choose = !station.driver.singleStation && !stations.some((s) => s.id === stationId);
  if (choose) return NextResponse.json({ stations, stationId: null, now: null, sensors: [] } satisfies StationTry);
  const reading = await askStation(familyId, { ...station, stationId });
  const now = stationWeather({ choices: [], quiet: false, reading, pressureChangeHpa: null, today: null }, units, Date.now());
  return NextResponse.json({
    stations, stationId: stationId || null, now, sensors: sensorList(reading, input.sensors ?? [], units),
  } satisfies StationTry);
}

async function saveInput(request: NextRequest, familyId: string, units: UnitSystem) {
  const input = stationInput.safeParse(await request.json().catch(() => null)).data;
  if (!input) return refuse("invalid_request");
  const found = await connectionFromInput(familyId, input);
  if (typeof found === "string") return refuse(found);
  const { station, open } = found;
  if (!station.driver.singleStation && !station.stationId) return refuse("station_needed");

  const before = await loadStationSetting(familyId);
  const known = before && (await stationConnection(familyId, before));
  const sameStation = !!before && !!known && known.stationId === station.stationId &&
    stationAccount(before.driver, before.config) === stationAccount(station.driver.id, open);
  // With the secrets this time: a new key for the same account.
  const sameKeys = sameStation && stationAccount(before.driver, known.config) === stationAccount(station.driver.id, station.config);
  // A new name or a switch needs no answer from the station.
  if (!sameKeys) await askStation(familyId, station);
  await saveStation(familyId, station, { name: input.name, sensors: input.sensors ?? before?.sensors ?? [] });
  if (!sameKeys) forgetStation(familyId);
  if (!sameStation) await clearHistory(familyId);
  return NextResponse.json(await settingsAnswer(familyId, units));
}

async function handle(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;
  const { familyId } = auth.session;
  const units = toUnitSystem(request.nextUrl.searchParams.get("units"));
  const alone = (work: () => Promise<NextResponse>) => withSettingLock(familyId, SETTINGS_KEYS.weatherStation, work);
  try {
    if (request.method === "POST") return await tryStation(request, familyId, units);
    if (request.method === "PUT") return await alone(() => saveInput(request, familyId, units));
    if (request.method === "DELETE") {
      return await alone(async () => {
        await removeStation(familyId);
        forgetStation(familyId);
        await clearHistory(familyId);
        return NextResponse.json(await settingsAnswer(familyId, units));
      });
    }
    return NextResponse.json(await settingsAnswer(familyId, units));
  } catch (err) {
    if (err instanceof StationError) return refuse(err.problem);
    await logApiError("weather station settings", err);
    return apiError("could not read or save the weather station", "internal_error");
  }
}

export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
