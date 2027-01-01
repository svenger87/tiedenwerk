import { createAdminClient } from "@/lib/db/server";
import { ecowittRequest, getEcowittCredentials } from "@/lib/ecowitt-provider";

function norm(value: number) { return ((value % 360) + 360) % 360; }
function solarUtc(date: Date, latitude: number, longitude: number, sunrise: boolean): Date | null {
  const start = new Date(Date.UTC(date.getUTCFullYear(), 0, 0));
  const day = Math.floor((+date - +start) / 86400000);
  const lngHour = longitude / 15;
  const t = day + ((sunrise ? 6 : 18) - lngHour) / 24;
  const m = 0.9856 * t - 3.289;
  const l = norm(m + 1.916 * Math.sin(m * Math.PI / 180) + 0.020 * Math.sin(2 * m * Math.PI / 180) + 282.634);
  let ra = norm(Math.atan(0.91764 * Math.tan(l * Math.PI / 180)) * 180 / Math.PI);
  ra += Math.floor(l / 90) * 90 - Math.floor(ra / 90) * 90;
  ra /= 15;
  const sinDec = 0.39782 * Math.sin(l * Math.PI / 180);
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosH = (Math.cos(90.833 * Math.PI / 180) - sinDec * Math.sin(latitude * Math.PI / 180)) /
    (cosDec * Math.cos(latitude * Math.PI / 180));
  if (cosH > 1 || cosH < -1) return null;
  const h = (sunrise ? 360 - Math.acos(cosH) * 180 / Math.PI : Math.acos(cosH) * 180 / Math.PI) / 15;
  const rawUtcHours = h + ra - 0.06571 * t - 6.622 - lngHour;
  const utcHours = ((rawUtcHours % 24) + 24) % 24;
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) + utcHours * 3600000);
  return utc;
}
function wallTime(date: Date, timeZone: string): { text: string; offset: number } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const hour = parts.find((p) => p.type === "hour")?.value ?? "00";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
  const localAsUtc = Date.UTC(
    Number(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(date)),
    Number(new Intl.DateTimeFormat("en-US", { timeZone, month: "numeric" }).format(date)) - 1,
    Number(new Intl.DateTimeFormat("en-US", { timeZone, day: "numeric" }).format(date)),
    Number(hour), Number(minute)
  );
  return { text: `${hour}:${minute}`, offset: Math.round((localAsUtc - +date) / 60000) * 60 };
}

type SunLocation = { lat: number; lon: number; timeZone: string };
const deviceLocationCache = new Map<string, { expiresAt: number; value: SunLocation | null }>();
const DEVICE_LOCATION_TTL = 6 * 60 * 60 * 1000;

function validTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }).format(new Date()); return true; }
  catch { return false; }
}

async function getEcowittDeviceLocation(familyId: string): Promise<SunLocation | null> {
  const cached = deviceLocationCache.get(familyId);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  let value: SunLocation | null = null;
  try {
    const credentials = await getEcowittCredentials(familyId);
    if (credentials) {
      const response = await ecowittRequest<{ latitude?: string | number; longitude?: string | number; date_zone_id?: string }>("device/info", credentials);
      const lat = Number(response.data?.latitude);
      const lon = Number(response.data?.longitude);
      const zone = response.data?.date_zone_id;
      if (Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180) {
        value = { lat, lon, timeZone: validTimeZone(zone) ? zone : "" };
      }
    }
  } catch {
    // Device metadata is optional; the configured weather coordinates remain a fallback.
  }
  deviceLocationCache.set(familyId, { expiresAt: Date.now() + DEVICE_LOCATION_TTL, value });
  return value;
}

export async function getFamilySunTimes(familyId: string): Promise<{ sunrise: string; sunset: string; timezoneOffset: number } | null> {
  const db = createAdminClient() as any;
  const { data } = await db.from("settings").select("key,value").eq("family_id", familyId)
    .in("key", ["weather_location", "timezone"]);
  const settings = new Map((data ?? []).map((row: any) => [row.key, row.value]));
  const location = settings.get("weather_location") as any;
  const configuredLat = Number(location?.lat);
  const configuredLon = Number(location?.lon);
  const configuredTimeZone = settings.get("timezone") as any;
  const configuredZone = typeof configuredTimeZone === "string" ? configuredTimeZone : configuredTimeZone?.timezone;
  const station = await getEcowittDeviceLocation(familyId);
  // Ecowitt device metadata is authoritative for a connected station. The
  // weather-location setting is often a city (without coordinates), which
  // previously caused the sunrise/sunset row to disappear altogether.
  const lat = station?.lat ?? (Number.isFinite(configuredLat) ? configuredLat : NaN);
  const lon = station?.lon ?? (Number.isFinite(configuredLon) ? configuredLon : NaN);
  const timeZone = station?.timeZone && validTimeZone(station.timeZone) ? station.timeZone : (validTimeZone(configuredZone) ? configuredZone : "Europe/Berlin");
  try {
    const now = new Date();
    const offset = wallTime(now, timeZone).offset;
    if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) {
      return { sunrise: "", sunset: "", timezoneOffset: offset };
    }
    const localDateParts = new Intl.DateTimeFormat("en-US", {
      timeZone, year: "numeric", month: "numeric", day: "numeric",
    }).formatToParts(now);
    const localYear = Number(localDateParts.find((part) => part.type === "year")?.value);
    const localMonth = Number(localDateParts.find((part) => part.type === "month")?.value);
    const localDay = Number(localDateParts.find((part) => part.type === "day")?.value);
    const localDate = new Date(Date.UTC(localYear, localMonth - 1, localDay, 12));
    const rise = solarUtc(localDate, lat, lon, true);
    const set = solarUtc(localDate, lat, lon, false);
    if (!rise || !set) return { sunrise: "", sunset: "", timezoneOffset: offset };
    const riseLocal = wallTime(rise, timeZone);
    const setLocal = wallTime(set, timeZone);
    return { sunrise: riseLocal.text, sunset: setLocal.text, timezoneOffset: riseLocal.offset };
  } catch {
    return { sunrise: "", sunset: "", timezoneOffset: 0 };
  }
}
