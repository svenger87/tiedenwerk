/**
 * Server-only Ecowitt API v3 client.
 * Credentials are read only from integration_secrets and never returned to clients.
 */
import { createAdminClient } from "@/lib/db/server";

export interface EcowittCredentials {
  application_key: string;
  api_key: string;
  mac: string;
  station_name?: string;
}

export interface EcowittEnvelope<T> {
  code: number;
  msg?: string;
  time?: string;
  data: T;
}

const API_BASE = "https://api.ecowitt.net/api/v3";

// Ecowitt documents a per-API-key rate limit of one request per second.
// Serialize requests in this server process so the dashboard's parallel
// weather/history requests do not burst the same key.
let ecowittQueue: Promise<void> = Promise.resolve();
let lastEcowittRequestAt = 0;
async function rateLimitedFetch(url: string, init: RequestInit): Promise<Response> {
  const request = ecowittQueue.then(async () => {
    const wait = Math.max(0, 1100 - (Date.now() - lastEcowittRequestAt));
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    lastEcowittRequestAt = Date.now();
    return fetch(url, init);
  });
  ecowittQueue = request.then(() => undefined, () => undefined);
  return request;
}


export async function getEcowittCredentials(familyId: string): Promise<EcowittCredentials | null> {
  const { data, error } = await (createAdminClient() as any)
    .from("integration_secrets")
    .select("value")
    .eq("family_id", familyId)
    .eq("key", "ecowitt")
    .maybeSingle();
  if (error) throw new Error("Could not read Ecowitt settings");
  const value = data?.value as Partial<EcowittCredentials> | undefined;
  if (!value || typeof value.application_key !== "string" ||
      typeof value.api_key !== "string" || typeof value.mac !== "string") return null;
  const credentials: EcowittCredentials = { application_key: value.application_key, api_key: value.api_key, mac: value.mac, station_name: typeof value.station_name === "string" ? value.station_name : undefined };
  // Existing connections predate station-name persistence. Resolve the name once
  // from the account's device list, then retain it with the encrypted credentials.
  if (!credentials.station_name) {
    try {
      const devices = await ecowittRequest<{ list?: Array<{ mac?: string; name?: string }> }>("device/list", credentials, { limit: "100", page: "1" });
      const device = devices.data?.list?.find((item) => item.mac?.toUpperCase() === credentials.mac.toUpperCase());
      credentials.station_name = device?.name?.trim() || "Ecowitt-Wetterstation";
      await saveEcowittCredentials(familyId, credentials);
    } catch {
      credentials.station_name = "Ecowitt-Wetterstation";
    }
  }
  return credentials;
}

export async function saveEcowittCredentials(familyId: string, credentials: EcowittCredentials): Promise<void> {
  const { error } = await (createAdminClient() as any).from("integration_secrets").upsert({
    family_id: familyId,
    key: "ecowitt",
    value: credentials,
    updated_at: new Date().toISOString(),
  }, { onConflict: "family_id,key" });
  if (error) throw new Error("Could not save Ecowitt settings");
}

export async function deleteEcowittCredentials(familyId: string): Promise<void> {
  const { error } = await (createAdminClient() as any).from("integration_secrets")
    .delete().eq("family_id", familyId).eq("key", "ecowitt");
  if (error) throw new Error("Could not remove Ecowitt settings");
}

export async function ecowittRequest<T>(
  endpoint: "device/list" | "device/info" | "device/real_time" | "device/history" | "device/callbacks",
  credentials: EcowittCredentials,
  params: Record<string, string> = {},
  fetchImpl: typeof fetch = fetch,
): Promise<EcowittEnvelope<T>> {
  const url = new URL(`${API_BASE}/${endpoint}`);
  url.searchParams.set("application_key", credentials.application_key);
  url.searchParams.set("api_key", credentials.api_key);
  if (endpoint !== "device/list") url.searchParams.set("mac", credentials.mac);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const init = {
        signal: AbortSignal.timeout(12_000),
        next: { revalidate: endpoint === "device/real_time" ? 60 : 0 },
      } as RequestInit;
      const response = fetchImpl === fetch
        ? await rateLimitedFetch(url.toString(), init)
        : await fetchImpl(url.toString(), init);
      if (!response.ok) {
        if (attempt === 0 && response.status >= 500) continue;
        throw new Error(`Ecowitt service returned HTTP ${response.status}`);
      }
      const payload = await response.json() as EcowittEnvelope<T>;
      if (payload?.code === 0) return payload;
      // Ecowitt's -1 code means temporarily busy; make one bounded retry.
      if (attempt === 0 && payload?.code === -1) continue;
      // Do not echo the full provider response: some APIs include request details.
      throw new Error(typeof payload?.msg === "string" ? `Ecowitt: ${payload.msg.slice(0, 120)}` : "Ecowitt returned an invalid response");
    } catch (error) {
      const retryable = error instanceof TypeError ||
        (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"));
      if (attempt === 0 && retryable) continue;
      throw error;
    }
  }
  throw new Error("Ecowitt request failed after retry");
}

type EcowittValue = { value?: string | number; unit?: string; time?: string | number };
type RecordValue = Record<string, unknown>;

function object(value: unknown): RecordValue | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as RecordValue : null;
}

function numeric(value: unknown): number | undefined {
  const raw = object(value)?.value ?? value;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

function findNumeric(root: unknown, candidates: string[]): number | undefined {
  const data = object(root);
  if (!data) return undefined;
  for (const candidate of candidates) {
    const parts = candidate.split(".");
    let current: unknown = data;
    for (const part of parts) current = object(current)?.[part];
    const found = numeric(current);
    if (found !== undefined) return found;
  }
  return undefined;
}

function flattenFields(value: unknown, prefix = "", out: Array<{ key: string; value: number; unit?: string; time?: string }> = []) {
  const record = object(value);
  if (!record) return out;
  if ("value" in record) {
    const n = numeric(record);
    if (n !== undefined) out.push({
      key: prefix,
      value: n,
      ...(typeof record.unit === "string" ? { unit: record.unit } : {}),
      ...(record.time !== undefined ? { time: String(record.time) } : {}),
    });
    return out;
  }
  for (const [key, child] of Object.entries(record)) {
    flattenFields(child, prefix ? `${prefix}.${key}` : key, out);
  }
  return out;
}

export interface EcowittCurrent {
  location: string;
  observedAt: string | null;
  temp: number | null;
  feelsLike: number | null;
  humidity: number | null;
  dewPoint: number | null;
  pressureRelative: number | null;
  pressureAbsolute: number | null;
  windSpeed: number | null;
  windGust: number | null;
  windDirection: number | null;
  rainRate: number | null;
  rainDaily: number | null;
  solarRadiation: number | null;
  uv: number | null;
  lightningDistance: number | null;
  lightningCount: number | null;
  fields: Array<{ key: string; value: number; unit?: string; time?: string }>;
  condition: string;
  conditionMain: string;
  conditionIcon: string;
}

/** Normalize the variable Ecowitt field tree while retaining every numeric field. */
export function normalizeEcowittCurrent(raw: unknown, location = "Ecowitt HP2000"): EcowittCurrent {
  const fields = flattenFields(raw);
  const get = (...keys: string[]) => findNumeric(raw, keys);
  const temp = get("outdoor.temperature", "outdoor.temp", "outdoor.temperature_c");
  const humidity = get("outdoor.humidity");
  const windSpeed = get("wind.wind_speed", "wind.speed");
  const windGust = get("wind.wind_gust", "wind.gust");
  const windDirection = get("wind.wind_direction", "wind.direction");
  const rainRate = get("rainfall.rain_rate", "rainfall.piezo.rain_rate", "rainfall.rate");
  const solar = get("solar_and_uvi.solar", "solar_and_uvi.solar_radiation", "solar.solar");
  const uv = get("solar_and_uvi.uvi", "solar_and_uvi.uv");
  const pressureRelative = get("pressure.relative");
  const pressureAbsolute = get("pressure.absolute");
  const dewPoint = get("outdoor.dew_point", "outdoor.dewpoint");
  const feelsLike = get("outdoor.feels_like", "outdoor.apparent_temperature", "outdoor.feelslike") ?? temp;
  const rainDaily = get("rainfall.daily", "rainfall.piezo.daily");
  const lightningDistance = get("lightning.distance");
  const lightningCount = get("lightning.count");
  const latest = fields.reduce<number | undefined>((max, f) => {
    const n = f.time ? Number(f.time) : NaN;
    return Number.isFinite(n) ? Math.max(max ?? n, n) : max;
  }, undefined);
  const wet = (rainRate ?? 0) > 0;
  const sunny = (solar ?? 0) > 80;
  const conditionMain = wet ? "Rain" : sunny ? "Clear" : "Clouds";
  const condition = wet ? "Regen" : sunny ? "Klar" : "Wetterstation";
  const conditionIcon = wet ? "10d" : sunny ? "01d" : "03d";
  return {
    location, observedAt: latest ? new Date(latest * 1000).toISOString() : null,
    temp: temp ?? null, feelsLike: feelsLike ?? null, humidity: humidity ?? null,
    dewPoint: dewPoint ?? null, pressureRelative: pressureRelative ?? null,
    pressureAbsolute: pressureAbsolute ?? null, windSpeed: windSpeed ?? null,
    windGust: windGust ?? null, windDirection: windDirection ?? null,
    rainRate: rainRate ?? null, rainDaily: rainDaily ?? null,
    solarRadiation: solar ?? null, uv: uv ?? null,
    lightningDistance: lightningDistance ?? null, lightningCount: lightningCount ?? null,
    fields, condition, conditionMain, conditionIcon,
  };
}

export async function fetchEcowittCurrent(credentials: EcowittCredentials, imperial = false): Promise<EcowittCurrent> {
  const result = await ecowittRequest<RecordValue>("device/real_time", credentials, {
    call_back: "all",
    temp_unitid: imperial ? "2" : "1",
    pressure_unitid: "3",
    wind_speed_unitid: imperial ? "9" : "7",
    rainfall_unitid: "12",
    solar_irradiance_unitid: "16",
  });
  return normalizeEcowittCurrent(result.data, credentials.station_name?.trim() || "Ecowitt-Wetterstation");
}


/** Ecowitt history uses timestamp-keyed `list` objects rather than real-time leaves. */
export function flattenEcowittHistory(raw: unknown): Array<{ key: string; observedAt: string; value: number; unit?: string }> {
  const output: Array<{ key: string; observedAt: string; value: number; unit?: string }> = [];
  const walk = (node: unknown, path: string, inheritedUnit?: string) => {
    const record = object(node);
    if (!record) return;
    const unit = typeof record.unit === "string" ? record.unit : inheritedUnit;
    if (record.list && typeof record.list === "object") {
      const points = object(record.list);
      if (points) for (const [timestamp, rawValue] of Object.entries(points)) {
        const epoch = Number(timestamp);
        const value = Number(rawValue);
        if (Number.isFinite(epoch) && Number.isFinite(value)) output.push({
          key: path, observedAt: new Date(epoch * 1000).toISOString(), value,
          ...(unit ? { unit } : {}),
        });
      }
      return;
    }
    for (const [key, child] of Object.entries(record)) {
      if (key === "unit" || key === "max" || key === "min") continue;
      walk(child, path ? `${path}.${key}` : key, unit);
    }
  };
  walk(raw, "");
  return output;
}

export async function fetchEcowittHistory(
  credentials: EcowittCredentials,
  start: Date,
  end: Date,
  cycle: "5min" | "30min" | "4hour" | "1day",
): Promise<Array<{ key: string; observedAt: string; value: number; unit?: string }>> {
  const fmt = (date: Date) => date.toISOString().slice(0, 19).replace("T", " ");
  const result = await ecowittRequest<unknown>("device/history", credentials, {
    start_date: fmt(start), end_date: fmt(end), cycle_type: cycle,
    call_back: "outdoor,indoor,wind,rainfall,pressure,solar_and_uvi,lightning",
    temp_unitid: "1", pressure_unitid: "3", wind_speed_unitid: "7",
    rainfall_unitid: "12", solar_irradiance_unitid: "16",
  });
  return flattenEcowittHistory(result.data);
}
