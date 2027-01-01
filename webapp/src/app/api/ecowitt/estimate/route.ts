import { NextRequest, NextResponse } from "next/server";
import { isFeaturePluginEnabled } from "@/lib/feature-plugin-server";
import { requireSession } from "@/lib/require-session";
import { createAdminClient } from "@/lib/db/server";

export const dynamic = "force-dynamic";
type Sample = { sensor_key: string; value: number; unit: string | null; observed_at: string };
const match = (key: string, ...parts: string[]) => parts.some((part) => key.toLowerCase().includes(part));
function latest(samples: Sample[], ...parts: string[]) {
  return samples.filter((s) => match(s.sensor_key, ...parts)).sort((a,b) => +new Date(b.observed_at)- +new Date(a.observed_at))[0];
}
function valueNear(samples: Sample[], target: Sample, hours: number, ...parts: string[]) {
  if (!target) return null;
  const t = +new Date(target.observed_at) - hours * 3600_000;
  const candidates = samples.filter((s) => match(s.sensor_key, ...parts) && +new Date(s.observed_at) <= t)
    .sort((a,b) => +new Date(b.observed_at)- +new Date(a.observed_at));
  return candidates[0] ?? null;
}
export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "ecowitt"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const since = new Date(Date.now() - 25 * 3600_000).toISOString();
  const { data, error } = await (createAdminClient() as any).from("ecowitt_observations")
    .select("sensor_key,value,unit,observed_at").eq("family_id", auth.session.familyId)
    .gte("observed_at", since).order("observed_at", { ascending: true }).limit(5000);
  if (error) return NextResponse.json({ error: "estimate_unavailable" }, { status: 500 });
  const samples = (data ?? []) as Sample[];
  const sampleTimes = new Set(samples.map((sample) => sample.observed_at)).size;
  const temp = latest(samples, "outdoor.temperature", "outdoor.temp");
  const pressure = latest(samples, "pressure.relative");
  const humidity = latest(samples, "outdoor.humidity");
  const rain = latest(samples, "rain_rate");
  const rainDaily = latest(samples, "rainfall.daily", "rainfall.piezo.daily");
  const wind = latest(samples, "wind.wind_speed");
  const gust = latest(samples, "wind.wind_gust");
  const direction = latest(samples, "wind.wind_direction");
  const dewPoint = latest(samples, "outdoor.dew_point", "outdoor.dewpoint");
  const solar = latest(samples, "solar_and_uvi.solar", "solar_and_uvi.solar_radiation");
  const uv = latest(samples, "solar_and_uvi.uvi", "solar_and_uvi.uv");
  const lightning = latest(samples, "lightning.distance");
  const strikes = latest(samples, "lightning.count");
  const tempOld = temp && valueNear(samples, temp, 3, "outdoor.temperature", "outdoor.temp");
  const directionOld = direction && valueNear(samples, direction, 3, "wind.wind_direction", "wind.direction");
  const pressureOld = pressure && valueNear(samples, pressure, 3, "pressure.relative");
  const pressure1h = pressure && valueNear(samples, pressure, 1, "pressure.relative");
  const pressure6h = pressure && valueNear(samples, pressure, 6, "pressure.relative");
  const pressure12h = pressure && valueNear(samples, pressure, 12, "pressure.relative");
  const temp24h = temp && valueNear(samples, temp, 24, "outdoor.temperature", "outdoor.temp");
  const pressure24h = pressure && valueNear(samples, pressure, 24, "pressure.relative");
  const tempDelta = temp && tempOld ? temp.value - tempOld.value : null;
  const directionShift = direction && directionOld ? Math.abs(((direction.value - directionOld.value + 540) % 360) - 180) : null;
  const pressureDelta = pressure && pressureOld ? pressure.value - pressureOld.value : null;
  const pressureDelta1h = pressure && pressure1h ? pressure.value - pressure1h.value : null;
  const pressureDelta6h = pressure && pressure6h ? pressure.value - pressure6h.value : null;
  const pressureDelta12h = pressure && pressure12h ? pressure.value - pressure12h.value : null;
  const tempDelta24h = temp && temp24h ? temp.value - temp24h.value : null;
  const pressureDelta24h = pressure && pressure24h ? pressure.value - pressure24h.value : null;
  const dewSpread = temp && dewPoint ? temp.value - dewPoint.value : null;
  const ageMinutes = temp ? Math.round((Date.now() - +new Date(temp.observed_at))/60000) : null;
  const fresh = ageMinutes !== null && ageMinutes <= 90;
  const metrics = {
    temperature: temp ? { value: temp.value, unit: temp.unit, change3h: tempDelta, change24h: tempDelta24h } : null,
    pressure: pressure ? { value: pressure.value, unit: pressure.unit, change1h: pressureDelta1h, change3h: pressureDelta, change6h: pressureDelta6h, change12h: pressureDelta12h, change24h: pressureDelta24h } : null,
    humidity: humidity ? { value: humidity.value, unit: humidity.unit, dewPointSpread: dewSpread } : null,
    wind: wind ? { value: wind.value, unit: wind.unit, gust: gust?.value ?? null, direction: direction?.value ?? null, directionShift3h: directionShift } : null,
    rain: rain ? { value: rain.value, unit: rain.unit, daily: rainDaily?.value ?? null } : null,
    solar: solar ? { value: solar.value, unit: solar.unit } : null,
    uv: uv ? { value: uv.value, unit: uv.unit } : null,
    lightning: lightning ? { distance: lightning.value, unit: lightning.unit, strikes: strikes?.value ?? null } : null,
  };
  const tendency24h = tempDelta24h !== null || pressureDelta24h !== null
    ? `24h tendency: ${tempDelta24h === null ? "temperature trend unavailable" : `temperature ${tempDelta24h >= 0 ? "+" : ""}${tempDelta24h.toFixed(1)}°`}; ${pressureDelta24h === null ? "pressure trend unavailable" : `pressure ${pressureDelta24h >= 0 ? "+" : ""}${pressureDelta24h.toFixed(1)} ${pressure?.unit ?? ""}`}.`
    : "24h tendency unavailable until sufficient history has accumulated.";

  // A deliberately conservative station-based nowcast, not a regional model.
  // Signals are weighted only when present and recent; contradictory signals
  // lower confidence rather than forcing a dramatic headline.
  let unsettledScore = 0;
  let availableSignals = 0;
  const addSignal = (score: number | null) => { if (score !== null && Number.isFinite(score)) { unsettledScore += score; availableSignals++; } };
  addSignal(pressureDelta1h === null ? null : pressureDelta1h <= -1.2 ? 2 : pressureDelta1h <= -0.5 ? 1 : pressureDelta1h >= 1 ? -1 : 0);
  addSignal(pressureDelta6h === null ? null : pressureDelta6h <= -2.5 ? 2 : pressureDelta6h <= -1 ? 1 : pressureDelta6h >= 2 ? -1 : 0);
  addSignal(tempDelta === null ? null : tempDelta >= 2 ? 1 : tempDelta <= -2 ? -0.5 : 0);
  addSignal(tempDelta24h === null ? null : tempDelta24h >= 5 ? 1 : tempDelta24h <= -5 ? -0.5 : 0);
  addSignal(humidity ? humidity.value >= 90 ? 1 : humidity.value <= 45 ? -1 : 0 : null);
  addSignal(dewSpread === null ? null : dewSpread <= 2 ? 1 : dewSpread >= 7 ? -1 : 0);
  addSignal(rain ? rain.value > 0 ? 2 : -0.25 : null);
  addSignal(wind ? wind.value >= 35 ? 1 : 0 : null);
  addSignal(gust ? gust.value >= 50 ? 1 : 0 : null);
  addSignal(solar ? solar.value > 250 ? -0.5 : 0 : null);
  addSignal(uv ? uv.value >= 7 ? -0.25 : 0 : null);
  addSignal(directionShift === null ? null : directionShift >= 120 ? 1 : 0);
  addSignal(lightning || strikes ? ((lightning?.value ?? 999) <= 15 || (strikes?.value ?? 0) > 0) ? 2 : 0 : null);
  const rainRisk = (rain?.value ?? 0) > 0 || (pressureDelta1h !== null && pressureDelta1h < -1 && (humidity?.value ?? 0) >= 85) || (dewSpread !== null && dewSpread < 1.5 && (humidity?.value ?? 0) >= 92) || ((rainDaily?.value ?? 0) > 0 && pressureDelta6h !== null && pressureDelta6h < -1);
  const windRisk = (wind?.value ?? 0) >= 35 || (gust?.value ?? 0) >= 50;

  // Precipitation phase: pressure and humidity help assess whether a change is
  // approaching, but they cannot tell rain from snow. For phase we use a
  // wet-bulb estimate (Stull approximation) from temperature + RH, and only
  // call it *currently snowing* when the station also measures precipitation.
  const toCelsius = (sample: Sample | null) => {
    if (!sample) return null;
    const unit = (sample.unit ?? "").toLowerCase();
    return unit.includes("f") && !unit.includes("%") ? (sample.value - 32) * 5 / 9 : sample.value;
  };
  const tempC = toCelsius(temp);
  const dewPointC = toCelsius(dewPoint);
  const rh = humidity?.value ?? null;
  const dewPointSpreadC = tempC !== null && dewPointC !== null ? tempC - dewPointC : null;
  const wetBulbC = tempC !== null && rh !== null && rh > 0 && rh <= 100
    ? tempC * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) + Math.atan(tempC + rh) - Math.atan(rh - 1.676331) + 0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.023101 * rh) - 4.686035
    : null;
  const rainUnit = (rain?.unit ?? "").toLowerCase();
  const rainRateMmH = rain ? (rainUnit.includes("in") ? rain.value * 25.4 : rain.value) : 0;
  const precipitationObserved = rainRateMmH >= 0.05;
  // Snow animation only for observed precipitation with a near-freezing wet
  // bulb. A dry sub-zero reading alone must never create falling snow.
  const snowNow = fresh && precipitationObserved && wetBulbC !== null && wetBulbC <= 1.0;
  const stormNow = fresh && lightning?.value !== undefined && lightning.value <= 15;
  // Humidity alone is not fog. Require near saturation and a very small
  // temperature/dew-point spread; this remains a local mist estimate because
  // the station does not measure visibility directly.
  const fogLikely = fresh && rh !== null && rh >= 97 && dewPointSpreadC !== null && dewPointSpreadC <= 1.5 && (wind?.value ?? 0) <= 10;
  // A cautious next-hours snow possibility, not a deterministic forecast.
  // Requires a moisture/precipitation signal and near-freezing air; falling
  // pressure raises confidence but is not used as a snow/rain discriminator.
  const snowPossible = fresh && rainRisk && tempC !== null && tempC <= 2.5 && tempC >= -8 &&
    rh !== null && rh >= 80 && (wetBulbC === null || wetBulbC <= 2.0) &&
    (pressureDelta === null || pressureDelta <= 0.5);
  const outlookKey = !fresh ? "insufficient"
    : snowNow || snowPossible ? "snow"
    : rainRisk ? "rain"
    : (lightning?.value ?? 999) <= 15 || (strikes?.value ?? 0) > 0 ? "lightning"
    : windRisk ? "wind"
    : unsettledScore >= 3 ? "unsettled"
    : unsettledScore <= -1 ? "stable"
    : "noChange";
  const localTrend = !fresh ? "Insufficient fresh station readings for a reliable local outlook."
    : snowNow ? "The station detects precipitation and the estimated wet-bulb temperature is near or below freezing; snow or wet snow is plausible locally."
    : snowPossible ? "Moisture and near-freezing temperatures make snow or sleet possible locally, but the station cannot confirm precipitation type."
    : rainRisk ? "Precipitation is being detected or conditions are becoming very moist; showers may continue or develop locally."
    : (lightning?.value ?? 999) <= 15 || (strikes?.value ?? 0) > 0 ? "The station reports nearby lightning activity; keep an eye on local warnings."
    : windRisk ? "Wind and/or gusts are elevated; breezy conditions may persist in the short term."
    : unsettledScore >= 3 ? "Several station signals point toward a more unsettled next few hours, although timing and precipitation remain uncertain."
    : unsettledScore <= -1 ? "Pressure and the available moisture/solar signals lean toward relatively stable conditions over the next few hours."
    : "No strong change signal stands out; similar local conditions are plausible over the next few hours.";
  const contradictions = (pressureDelta1h !== null && pressureDelta6h !== null && Math.sign(pressureDelta1h) !== Math.sign(pressureDelta6h)) ||
    ((rain?.value ?? 0) > 0 && pressureDelta1h !== null && pressureDelta1h > 1);
  const localConfidence: "low" | "medium" | "high" = !fresh || availableSignals < 3 || contradictions || sampleTimes < 8 ? "low" : availableSignals >= 8 && sampleTimes >= 60 ? "high" : availableSignals >= 5 && sampleTimes >= 24 ? "medium" : "low";
  return NextResponse.json({
    source: "Ecowitt station-based local nowcast (not an official meteorological forecast)",
    horizonHours: 6, outlook: localTrend, outlookKey, tendency24h,
    tendency24hValues: { temperature: tempDelta24h, pressure: pressureDelta24h, pressureUnit: pressure?.unit ?? "hPa" },
    confidence: localConfidence, metrics,
    rainRisk, windRisk, snowNow, snowPossible, stormNow, fogLikely, wetBulbC, precipitationObserved, availableSignals, unsettledScore,
    pressureTendencies: { "1h": pressureDelta1h, "3h": pressureDelta, "6h": pressureDelta6h, "12h": pressureDelta12h },
    historySamples: sampleTimes, stale: !fresh, ageMinutes,
  }, { headers: { "Cache-Control": "private, no-store" } });
}
