import { NextRequest, NextResponse } from "next/server";
import { isFeaturePluginEnabled } from "@/lib/feature-plugin-server";
import { createAdminClient } from "@/lib/db/server";
import { requireSession } from "@/lib/require-session";
import { requireSettingsUnlock } from "@/lib/settings-pin";
import { fetchHomeAssistantStates } from "@/lib/locations/home-assistant";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "family-locations"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  try {
    const [states, peopleResult, mappingsResult] = await Promise.all([
      fetchHomeAssistantStates(auth.session.familyId),
      createAdminClient().from("people").select("id,name,color,avatar_url").eq("family_id", auth.session.familyId).is("deleted_at", null),
      (createAdminClient() as any).from("family_person_location_sources").select("person_id,tracker_entity_id,battery_entity_id,battery_state_entity_id,geocoded_entity_id,enabled").eq("family_id", auth.session.familyId),
    ]);
    if (peopleResult.error || mappingsResult.error) throw new Error("database_read_failed");
    const entities = states.filter((s: any) => s.entity_id.startsWith("device_tracker.") || (s.entity_id.startsWith("sensor.") && (/battery|geocoded_location/i.test(s.entity_id) || /battery|geocoded/i.test(String(s.attributes?.device_class ?? ""))))).map((s: any) => ({
      entity_id: s.entity_id,
      name: s.attributes?.friendly_name || s.entity_id,
      domain: s.entity_id.split(".")[0],
      state: s.state,
      device_class: s.attributes?.device_class ?? null,
      unit: s.attributes?.unit_of_measurement ?? null,
    }));
    return NextResponse.json({ entities, people: peopleResult.data ?? [], mappings: mappingsResult.data ?? [] });
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown_error";
    return NextResponse.json({ error: message }, { status: message === "home_assistant_not_configured" ? 400 : 502 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "family-locations"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;
  let body: any;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }
  if (typeof body?.personId !== "string") return NextResponse.json({ error: "personId_required" }, { status: 400 });
  const db = createAdminClient() as any;
  if (!body.trackerEntityId) {
    const { error } = await db.from("family_person_location_sources").delete().eq("family_id", auth.session.familyId).eq("person_id", body.personId);
    if (error) return NextResponse.json({ error: "save_failed" }, { status: 500 });
    return NextResponse.json({ removed: true });
  }
  if (typeof body.trackerEntityId !== "string" || !/^device_tracker\.[a-z0-9_]+$/.test(body.trackerEntityId)) return NextResponse.json({ error: "invalid_tracker" }, { status: 400 });
  for (const key of ["batteryEntityId", "batteryStateEntityId", "geocodedEntityId"]) {
    if (body[key] != null && (typeof body[key] !== "string" || !/^sensor\.[a-z0-9_]+$/.test(body[key]))) return NextResponse.json({ error: `invalid_${key}` }, { status: 400 });
  }
  const { data: person } = await db.from("people").select("id").eq("id", body.personId).eq("family_id", auth.session.familyId).is("deleted_at", null).maybeSingle();
  if (!person) return NextResponse.json({ error: "person_not_found" }, { status: 404 });
  let states;
  try { states = await fetchHomeAssistantStates(auth.session.familyId); } catch { return NextResponse.json({ error: "home_assistant_unavailable" }, { status: 502 }); }
  const available = new Set(states.map((s: any) => s.entity_id));
  if (!available.has(body.trackerEntityId) || [body.batteryEntityId, body.batteryStateEntityId, body.geocodedEntityId].some((id) => id && !available.has(id))) return NextResponse.json({ error: "entity_not_found_in_home_assistant" }, { status: 400 });
  const { error } = await db.from("family_person_location_sources").upsert({
    family_id: auth.session.familyId, person_id: body.personId, tracker_entity_id: body.trackerEntityId,
    battery_entity_id: body.batteryEntityId || null, battery_state_entity_id: body.batteryStateEntityId || null,
    geocoded_entity_id: body.geocodedEntityId || null, enabled: true, updated_at: new Date().toISOString(),
  }, { onConflict: "family_id,person_id" });
  if (error) return NextResponse.json({ error: error.code === "23505" ? "tracker_already_assigned" : "save_failed" }, { status: error.code === "23505" ? 409 : 500 });
  return NextResponse.json({ saved: true });
}
