import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/db/server";
import { isFeaturePluginEnabled } from "@/lib/feature-plugin-server";
import { requireLocationAgent } from "@/lib/location-agent";
import { validCoordinates } from "@/lib/location-validation";

export const dynamic = "force-dynamic";

let nominatimQueue: Promise<void> = Promise.resolve();
let lastNominatimAt = 0;

async function reverseGeocode(latitude: number, longitude: number): Promise<string | null> {
  const task = nominatimQueue.then(async () => {
    const wait = Math.max(0, 1100 - (Date.now() - lastNominatimAt));
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    lastNominatimAt = Date.now();
    const url = new URL("https://nominatim.openstreetmap.org/reverse");
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("lat", String(latitude));
    url.searchParams.set("lon", String(longitude));
    url.searchParams.set("zoom", "18");
    const response = await fetch(url, {
      headers: { "User-Agent": "Tiedenwerk-Family-Dashboard/5.0" },
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
    });
    if (!response.ok) return null;
    const result = await response.json();
    const a = result?.address ?? {};
    const street = [a.road, a.house_number].filter(Boolean).join(" ");
    const district = a.suburb || a.neighbourhood || a.quarter || a.city_district;
    const town = a.city || a.town || a.village || a.municipality;
    return [street, district, town].filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i).join(", ") || result?.name || null;
  });
  nominatimQueue = task.then(() => undefined, () => undefined);
  try { return await task; } catch { return null; }
}

function distanceMetres(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = (n: number) => n * Math.PI / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export async function POST(request: NextRequest) {
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (request.nextUrl.protocol !== "https:" && forwardedProto !== "https") {
    return NextResponse.json({ error: "https_required" }, { status: 400 });
  }
  const authHeader = request.headers.get("authorization") ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (token.length < 32 || token.length > 256) return NextResponse.json({ error: "not_authenticated" }, { status: 401 });

  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "body must be JSON" }, { status: 400 }); }
  if (!validCoordinates(body)) return NextResponse.json({ error: "invalid_location" }, { status: 400 });

  const agent = await requireLocationAgent(token);
  if (!agent) return NextResponse.json({ error: "not_authenticated" }, { status: 401 });
  if (!(await isFeaturePluginEnabled(agent.family_id, "family-locations"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const db = createAdminClient() as any;
  if (agent.last_reported_at && Date.now() - new Date(agent.last_reported_at).getTime() < 10_000) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const { data: device, error: deviceError } = await db.from("devices")
    .select("id, family_id, person_id, is_kiosk")
    .eq("id", agent.device_id).eq("family_id", agent.family_id).maybeSingle();
  if (deviceError || !device || device.person_id !== agent.person_id || device.is_kiosk) {
    return NextResponse.json({ error: "device_assignment_changed" }, { status: 403 });
  }
  const { data: activePerson } = await db.from("people").select("id")
    .eq("id", agent.person_id).eq("family_id", agent.family_id).is("deleted_at", null).maybeSingle();
  if (!activePerson) {
    await db.from("device_location_agents").update({ enabled: false, token_hash: null, updated_at: new Date().toISOString() })
      .eq("device_id", agent.device_id);
    await db.from("device_locations").delete().eq("device_id", agent.device_id);
    return NextResponse.json({ error: "person_no_longer_active" }, { status: 403 });
  }

  const capturedAt = new Date(body.capturedAt).toISOString();
  const { data: previous } = await db.from("device_locations")
    .select("latitude, longitude, address_label, captured_at")
    .eq("device_id", agent.device_id).maybeSingle();
  if (previous?.captured_at && Date.parse(capturedAt) <= Date.parse(previous.captured_at)) {
    return NextResponse.json({ error: "stale_location_timestamp" }, { status: 409 });
  }
  const movedEnough = !previous || distanceMetres(previous.latitude, previous.longitude, body.latitude, body.longitude) > 250;
  let addressLabel: string | null = previous?.address_label ?? null;
  if (movedEnough) {
    addressLabel = (await reverseGeocode(body.latitude, body.longitude)) || addressLabel;
  }
  const row = {
    device_id: agent.device_id, family_id: agent.family_id,
    latitude: body.latitude, longitude: body.longitude,
    accuracy_m: body.accuracy ?? null, altitude_m: body.altitude ?? null,
    speed_mps: body.speed ?? null, heading_deg: body.heading ?? null,
    battery_percent: body.batteryPercent ?? null,
    address_label: addressLabel,
    captured_at: capturedAt, received_at: new Date().toISOString()
  };
  const { error: saveError } = await db.from("device_locations").upsert(row, { onConflict: "device_id" });
  if (saveError) return NextResponse.json({ error: "could_not_save_location" }, { status: 500 });
  await db.from("device_location_agents").update({ last_reported_at: new Date().toISOString() })
    .eq("device_id", agent.device_id);
  return NextResponse.json({ accepted: true });
}
