import { NextRequest, NextResponse } from "next/server";
import { isFeaturePluginEnabled } from "@/lib/feature-plugin-server";
import { createAdminClient } from "@/lib/db/server";
import { requireSession } from "@/lib/require-session";
import { fetchHomeAssistantStates, stateMap } from "@/lib/locations/home-assistant";

export const dynamic = "force-dynamic";

const addressCache = new Map<string, { value: string | null; expires: number }>();
let geocodeQueue: Promise<void> = Promise.resolve();
let lastGeocodeAt = 0;


type ZoneState = {
  entity_id: string;
  state: string;
  attributes?: Record<string, unknown>;
};

function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (value: number) => value * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function zoneLabelForTracker(
  trackerState: string,
  latitude: number | null,
  longitude: number | null,
  zones: ZoneState[],
): string | null {
  const usableZones = zones.filter((zone) => {
    const attrs = zone.attributes ?? {};
    return typeof attrs.latitude === "number" && typeof attrs.longitude === "number" &&
      zone.state !== "unavailable" && zone.state !== "unknown";
  });

  // Prefer an actual coordinate/radius match. If zones overlap, the smallest
  // containing zone is the most specific one and therefore wins.
  if (latitude != null && longitude != null) {
    const matches = usableZones
      .map((zone) => {
        const attrs = zone.attributes ?? {};
        const radius = typeof attrs.radius === "number" && attrs.radius > 0 ? attrs.radius : 100;
        return {
          zone,
          radius,
          distance: distanceMeters(latitude, longitude, attrs.latitude as number, attrs.longitude as number),
        };
      })
      .filter((entry) => entry.distance <= entry.radius)
      .sort((a, b) => a.radius - b.radius || a.distance - b.distance);
    if (matches.length) {
      const match = matches[0].zone;
      const friendlyName = match.attributes?.friendly_name;
      return typeof friendlyName === "string" && friendlyName.trim()
        ? friendlyName.trim()
        : match.entity_id.replace(/^zone\./, "").replace(/_/g, " ");
    }
  }

  // Some trackers expose the zone slug as their state (e.g. "work").
  const state = trackerState.trim().toLowerCase();
  if (state && !["home", "not_home", "unknown", "unavailable"].includes(state)) {
    const match = zones.find((zone) =>
      zone.entity_id.replace(/^zone\./, "").toLowerCase() === state ||
      (typeof zone.attributes?.friendly_name === "string" &&
        (zone.attributes.friendly_name as string).trim().toLowerCase() === state)
    );
    if (match) {
      const friendlyName = match.attributes?.friendly_name;
      return typeof friendlyName === "string" && friendlyName.trim()
        ? friendlyName.trim()
        : match.entity_id.replace(/^zone\./, "").replace(/_/g, " ");
    }
  }
  return null;
}
async function reverseGeocode(latitude: number, longitude: number): Promise<string | null> {
  const key = `${latitude.toFixed(3)},${longitude.toFixed(3)}`;
  const cached = addressCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const task = geocodeQueue.then(async () => {
    const wait = Math.max(0, 1100 - (Date.now() - lastGeocodeAt));
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    lastGeocodeAt = Date.now();
    const url = new URL("https://nominatim.openstreetmap.org/reverse");
    url.searchParams.set("format", "jsonv2"); url.searchParams.set("lat", String(latitude));
    url.searchParams.set("lon", String(longitude)); url.searchParams.set("zoom", "18");
    const response = await fetch(url, { headers: { "User-Agent": "Tiedenwerk-Family-Dashboard/5.1" }, signal: AbortSignal.timeout(2500), cache: "no-store" });
    if (!response.ok) return null;
    const result = await response.json(); const a = result?.address ?? {};
    const street = [a.road, a.house_number].filter(Boolean).join(" ");
    const district = a.suburb || a.neighbourhood || a.quarter || a.city_district;
    const town = a.city || a.town || a.village || a.municipality;
    const label = [street, district, town].filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i).join(", ") || result?.name || null;
    addressCache.set(key, { value: label, expires: Date.now() + 30 * 60_000 });
    return label;
  });
  geocodeQueue = task.then(() => undefined, () => undefined);
  try { return await task; } catch { return null; }
}

export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "family-locations"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const db = createAdminClient() as any;
  const [{ data: mappings, error: mappingError }, { data: people, error: peopleError }] = await Promise.all([
    db.from("family_person_location_sources").select("person_id,tracker_entity_id,battery_entity_id,battery_state_entity_id,geocoded_entity_id,updated_at").eq("family_id", auth.session.familyId).eq("enabled", true),
    db.from("people").select("id,name,color,avatar_url").eq("family_id", auth.session.familyId).is("deleted_at", null),
  ]);
  if (mappingError || peopleError) return NextResponse.json({ error: "database_read_failed" }, { status: 500 });
  try {
    const allStates = await fetchHomeAssistantStates(auth.session.familyId);
    const states = stateMap(allStates);
    const zones = allStates.filter((state: any) => state.entity_id?.startsWith("zone.")) as ZoneState[];
    const mappedTrackerIds = new Set((mappings ?? []).map((mapping: any) => mapping.tracker_entity_id));
    const locations = (await Promise.all((mappings ?? []).map(async (mapping: any) => {
      const person = people?.find((p: any) => p.id === mapping.person_id);
      const tracker = states.get(mapping.tracker_entity_id);
      if (!person || !tracker) return null;
      const attrs: any = tracker.attributes ?? {};
      const latitude = typeof attrs.latitude === "number" ? attrs.latitude : null;
      const longitude = typeof attrs.longitude === "number" ? attrs.longitude : null;
      const batteryState = mapping.battery_entity_id ? states.get(mapping.battery_entity_id) : null;
      const battery = batteryState && Number.isFinite(Number(batteryState.state)) ? Number(batteryState.state) : null;
      const chargingState = mapping.battery_state_entity_id ? states.get(mapping.battery_state_entity_id) : null;
      const geocoded = mapping.geocoded_entity_id ? states.get(mapping.geocoded_entity_id) : null;
      const zoneName = zoneLabelForTracker(tracker.state, latitude, longitude, zones);
      let addressLabel = geocoded && !["unknown", "unavailable"].includes(geocoded.state) ? geocoded.state :
        (typeof attrs.location_name === "string" ? attrs.location_name : null);
      if (!zoneName && !addressLabel && latitude != null && longitude != null) {
        addressLabel = await reverseGeocode(latitude, longitude);
      }
      const displayLocation = zoneName ?? addressLabel ??
        (tracker.state === "home" ? "Zuhause" : tracker.state === "not_home" ? "Unterwegs" : "Standort unbekannt");
      return {
        personId: person.id, personName: person.name, color: person.color, avatarUrl: person.avatar_url,
        trackerEntityId: mapping.tracker_entity_id, trackerName: attrs.friendly_name ?? mapping.tracker_entity_id,
        state: tracker.state, latitude, longitude,
        accuracyM: typeof attrs.gps_accuracy === "number" ? attrs.gps_accuracy : null,
        batteryPercent: battery, batteryState: chargingState?.state ?? null,
        zoneName, addressLabel, displayLocation,
        capturedAt: tracker.last_updated ?? tracker.last_changed ?? null,
        sourceType: attrs.source_type ?? null,
      };
    }))).filter(Boolean);
    // Other Home Assistant trackers are offered separately. They never become
    // family members automatically and are never mixed with the person's
    // explicitly assigned tracker.
    const additionalDevices = allStates
      .filter((state: any) => state.entity_id?.startsWith("device_tracker.") && !mappedTrackerIds.has(state.entity_id))
      .map((state: any) => {
        const attrs: any = state.attributes ?? {};
        const latitude = typeof attrs.latitude === "number" ? attrs.latitude : null;
        const longitude = typeof attrs.longitude === "number" ? attrs.longitude : null;
        return {
          entityId: state.entity_id,
          name: attrs.friendly_name ?? state.entity_id,
          state: state.state,
          latitude,
          longitude,
          accuracyM: typeof attrs.gps_accuracy === "number" ? attrs.gps_accuracy : null,
          capturedAt: state.last_updated ?? state.last_changed ?? null,
          hasLocation: latitude != null && longitude != null,
        };
      });
    return NextResponse.json({ locations, additionalDevices });
  } catch (error) {
    const message = error instanceof Error ? error.message : "home_assistant_unavailable";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
