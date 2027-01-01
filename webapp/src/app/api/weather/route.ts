import { NextRequest, NextResponse } from "next/server";
import {
  toUnitSystem,
  windSpeedForDisplay,
  visibilityForDisplay,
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
import { isFeaturePluginEnabled } from "@/lib/feature-plugin-server";
import { getEcowittCredentials, fetchEcowittCurrent } from "@/lib/ecowitt-provider";
import { getFamilySunTimes } from "@/lib/ecowitt-sun";
import { storeEcowittSnapshot } from "@/lib/ecowitt-storage";

function formatTime(timestamp: number, timezoneOffset: number): string {
  const date = new Date((timestamp + timezoneOffset) * 1000);
  const hours = date.getUTCHours().toString().padStart(2, "0");
  const minutes = date.getUTCMinutes().toString().padStart(2, "0");
  return `${hours}:${minutes}`;
}

export async function GET(request: NextRequest) {
  // Only a signed-in screen: the key's quota is the household's.
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  const searchParams = request.nextUrl.searchParams;
  const lat = searchParams.get("lat");
  const lon = searchParams.get("lon");
  const city = searchParams.get("city");
  const lang = weatherLang(searchParams.get("lang"));
  const units = toUnitSystem(searchParams.get("units"));

  // Prefer the family's Ecowitt station when enabled and configured. If it is
  // temporarily unavailable, continue to OpenWeather below as a fallback.
  let ecowittFailure: unknown = null;
  try {
    if (await isFeaturePluginEnabled(auth.session.familyId, "ecowitt")) {
      const credentials = await getEcowittCredentials(auth.session.familyId);
      if (credentials) {
        const station = await fetchEcowittCurrent(credentials, units === "imperial");
        if (station.temp !== null && station.humidity !== null && station.windSpeed !== null) {
          await storeEcowittSnapshot(auth.session.familyId, station);
          const sunTimes = await getFamilySunTimes(auth.session.familyId);
          return NextResponse.json({
            temp: Math.round(station.temp * 10) / 10,
            feelsLike: Math.round((station.feelsLike ?? station.temp) * 10) / 10,
            condition: mapCondition(station.conditionMain, lang),
            conditionMain: station.conditionMain,
            conditionIcon: station.conditionIcon,
            humidity: station.humidity,
            windSpeed: Math.round(station.windSpeed * 10) / 10,
            ...(typeof station.windDirection === "number" ? { windDeg: station.windDirection } : {}),
            location: station.location,
            high: Math.round(station.temp * 10) / 10,
            low: Math.round(station.temp * 10) / 10,
            sunrise: sunTimes?.sunrise ?? "",
            sunset: sunTimes?.sunset ?? "",
            timezoneOffset: sunTimes?.timezoneOffset ?? 0,
            units,
            source: "ecowitt",
            observedAt: station.observedAt,
            dewPoint: station.dewPoint,
            pressureRelative: station.pressureRelative,
            pressureAbsolute: station.pressureAbsolute,
            windGust: station.windGust,
            rainRate: station.rainRate,
            rainDaily: station.rainDaily,
            solarRadiation: station.solarRadiation,
            uv: station.uv,
            lightningDistance: station.lightningDistance,
            lightningCount: station.lightningCount,
          }, { headers: { "Cache-Control": "private, no-store" } });
        }
        ecowittFailure = new Error("Ecowitt is missing required outdoor readings");
      }
    }
  } catch (error) {
    ecowittFailure = error;
    console.error("Ecowitt weather unavailable; trying OpenWeather fallback:", error instanceof Error ? error.message : "unknown");
  }
  // The family's own key from Settings, else the server's (lib/api-keys.ts).
  const apiKey = await resolveOpenWeatherKey(auth.session.familyId);

  if (!apiKey) {
    if (ecowittFailure) {
      return NextResponse.json({ error: "Ecowitt station unavailable" }, { status: 502 });
    }
    return NextResponse.json({ configured: false }, { status: 200 });
  }

  const where = placeFrom(lat, lon, city);
  if (!where.ok) {
    return where.reason === "invalid_coordinates"
      ? NextResponse.json({ error: "Invalid coordinates configured" }, { status: 400 })
      : NextResponse.json({ error: "Either lat/lon or city parameter required" }, { status: 400 });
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
        return NextResponse.json(
          { error: "Location not found" },
          { status: 404 }
        );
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

    return NextResponse.json(weather);
  } catch (error) {
    console.error("Weather API error:", error);
    return NextResponse.json(
      { error: "Failed to fetch weather data" },
      { status: 500 }
    );
  }
}
