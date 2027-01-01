import { NextRequest, NextResponse } from "next/server";
import {
  toUnitSystem,
  windSpeedForDisplay,
  visibilityForDisplay,
  type UnitSystem,
} from "@/lib/weather-units";
import {
  fetchAirQuality,
  fetchDatedOpenWeather,
  mapCondition,
  OpenWeatherError,
  placeFrom,
  weatherLang,
  type OpenWeatherCurrent,
} from "@/lib/weather-provider";
import { resolveOpenWeatherKey } from "@/lib/api-keys";
import { requireSession } from "@/lib/require-session";
import { WEATHER_EXPIRED_MS } from "@/lib/weather-age";
import { familyStation } from "@/lib/weather-station/service";
import { stationWeather, withStation } from "@/lib/weather-station/merge";
import type { ServiceMissing } from "@/lib/weather-station/types";

function formatTime(timestamp: number, timezoneOffset: number): string {
  const date = new Date((timestamp + timezoneOffset) * 1000);
  const hours = date.getUTCHours().toString().padStart(2, "0");
  const minutes = date.getUTCMinutes().toString().padStart(2, "0");
  return `${hours}:${minutes}`;
}

interface ServiceAnswer {
  body: object;
  status: number;
  /** Absent when `body` is the weather. */
  missing?: ServiceMissing;
  /** How old the weather is. */
  ageMs?: number;
}

/** What the weather service says, and the whole answer for a family without a station. */
async function serviceWeather(familyId: string, searchParams: URLSearchParams, units: UnitSystem): Promise<ServiceAnswer> {
  const lat = searchParams.get("lat");
  const lon = searchParams.get("lon");
  const city = searchParams.get("city");
  const lang = weatherLang(searchParams.get("lang"));
  // The family's own key from Settings, else the server's (lib/api-keys.ts).
  const apiKey = await resolveOpenWeatherKey(familyId);

  if (!apiKey) {
    return { body: { configured: false }, status: 200, missing: "no_key" };
  }

  const where = placeFrom(lat, lon, city);
  if (!where.ok) {
    const error = where.reason === "invalid_coordinates"
      ? "Invalid coordinates configured"
      : "Either lat/lon or city parameter required";
    return { body: { error }, status: 400, missing: "no_location" };
  }

  try {
    // Through lib/weather-provider so the assistant's /weather shares this
    // request's cache entry (10 minutes) instead of paying for its own.
    let data: OpenWeatherCurrent;
    let answeredAt: number | null;
    try {
      ({ data, answeredAt } = await fetchDatedOpenWeather<OpenWeatherCurrent>("weather", where.place, units, lang, apiKey));
    } catch (err) {
      if (err instanceof OpenWeatherError && err.status === 404) {
        return { body: { error: "Location not found" }, status: 404, missing: "location_not_found" };
      }
      throw err;
    }

    // Air quality for the same place, by the coordinates the provider
    // resolved: one more cached request (10 minutes, like the conditions),
    // null when the key or the provider will not give it.
    const airQuality = data.coord ? await fetchAirQuality(data.coord, apiKey) : null;

    // When the provider gave this reading.
    const updatedAt = answeredAt ?? (typeof data.dt === "number" ? data.dt * 1000 : undefined);

    // Transform to our format
    const weather = {
      temp: Math.round(data.main.temp),
      feelsLike: Math.round(data.main.feels_like),
      condition: mapCondition(data.weather[0].main, lang),
      conditionMain: data.weather[0].main,
      conditionIcon: data.weather[0].icon,
      humidity: data.main.humidity,
      // m/s → km/h for metric; imperial already arrives as mph.
      windSpeed: windSpeedForDisplay(data.wind.speed, units),
      // Where the wind comes from, degrees clockwise from north. Absent when
      // the provider leaves it out (it does in calm air).
      ...(typeof data.wind.deg === "number" ? { windDeg: data.wind.deg } : {}),
      location: data.name,
      high: Math.round(data.main.temp_max),
      low: Math.round(data.main.temp_min),
      // Always metres from the API, whatever `units` says.
      visibility: visibilityForDisplay(data.visibility, units),
      sunrise: formatTime(data.sys.sunrise, data.timezone),
      sunset: formatTime(data.sys.sunset, data.timezone),
      // Seconds east of UTC at the *forecast location*. sunrise/sunset
      // above are already in that zone, so anything comparing them
      // against "now" needs this or it compares two different clocks —
      // which is what drew the sun at the wrong point of its arc for any
      // board configured to a city in another zone.
      timezoneOffset: data.timezone,
      // OpenWeatherMap's index, 1 (Good) to 5 (Very Poor); left out when unknown.
      ...(airQuality !== null ? { airQuality } : {}),
      // Echoed back so the client labels the numbers with the system
      // they were actually produced in, even if the setting changed
      // while this response was in flight.
      units,
      // When the provider gave this reading, epoch milliseconds: the copy the
      // server holds outlives a provider that stopped answering, and the
      // screen has to be able to tell (lib/weather-age.ts).
      updatedAt,
      // The same as an age, by this server's clock: the screen's may be wrong.
      ageMs: updatedAt === undefined ? undefined : Math.max(0, Date.now() - updatedAt),
    };

    return { body: weather, status: 200, ageMs: weather.ageMs };
  } catch (error) {
    console.error("Weather API error:", error);
    return { body: { error: "Failed to fetch weather data" }, status: 500, missing: "unreachable" };
  }
}

/**
 * GET /api/weather?lat&lon|city&lang&units
 *
 * The weather now. What the family's own station measures takes the place of
 * the service's values, and `station` says what else it has
 * (lib/weather-station). While it is quiet the service's values are back and
 * `station` says since when. With the station's values alone the answer has
 * no sky, range or sun times, and `missing` says why; so it is once the
 * service's last copy is too old to be "now", or the age of its sky would
 * take the station's fresh temperature off the screens. A family without a
 * station gets the service's answer as it is.
 */
export async function GET(request: NextRequest) {
  // Only a signed-in screen: the key's quota is the household's.
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  const { familyId } = auth.session;
  const units = toUnitSystem(request.nextUrl.searchParams.get("units"));
  const [service, station] = await Promise.all([
    serviceWeather(familyId, request.nextUrl.searchParams, units),
    familyStation(familyId),
  ]);
  if (!station) return NextResponse.json(service.body, { status: service.status });

  const now = Date.now();
  const block = stationWeather(station, units, now);
  if (station.quiet) return NextResponse.json({ ...service.body, station: block }, { status: service.status });
  const { measuredAt, temperatureC } = station.reading;
  const expired = temperatureC !== undefined && (service.ageMs ?? 0) > WEATHER_EXPIRED_MS;
  const missing = service.missing ?? (expired ? "unreachable" : undefined);
  if (!missing) return NextResponse.json({ ...withStation(service.body, station.reading, units), station: block });
  const alone = { units, updatedAt: Date.parse(measuredAt), ageMs: block.ageMs, missing, station: block };
  return NextResponse.json(withStation(alone, station.reading, units));
}
