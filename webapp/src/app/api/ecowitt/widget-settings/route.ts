import { NextRequest, NextResponse } from "next/server";
import { isFeaturePluginEnabled } from "@/lib/feature-plugin-server";
import { requireSession } from "@/lib/require-session";
import { createAdminClient } from "@/lib/db/server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "ecowitt"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const db = createAdminClient() as any;
  const [{ data: pref }, { data: mappings, error }] = await Promise.all([
    db.from("integration_secrets").select("value").eq("family_id", auth.session.familyId).eq("key", "ecowitt_widget").maybeSingle(),
    db.from("ecowitt_sensor_mappings").select("sensor_key,display_name,role,show_on_widget").eq("family_id", auth.session.familyId),
  ]);
  if (error) return NextResponse.json({ error: "read_failed" }, { status: 500 });
  const value = pref?.value && typeof pref.value === "object" ? pref.value as Record<string, unknown> : {};
  return NextResponse.json({ showForecast: value.showForecast !== false, showSensorReadings: value.showSensorReadings !== false, showWeatherMap: value.showWeatherMap !== false, mappings: mappings ?? [] }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PUT(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "ecowitt"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const body = await request.json().catch(() => null) as { showForecast?: unknown; showSensorReadings?: unknown; showWeatherMap?: unknown } | null;
  if (!body || ![body.showForecast, body.showSensorReadings, body.showWeatherMap].some((v) => typeof v === "boolean")) return NextResponse.json({ error: "invalid_preferences" }, { status: 400 });
  const db = createAdminClient() as any;
  const { data: existing } = await db.from("integration_secrets").select("value").eq("family_id", auth.session.familyId).eq("key", "ecowitt_widget").maybeSingle();
  const previous = existing?.value && typeof existing.value === "object" ? existing.value as Record<string, unknown> : {};
  const value = { showForecast: previous.showForecast !== false, showSensorReadings: previous.showSensorReadings !== false, showWeatherMap: previous.showWeatherMap !== false, ...Object.fromEntries(Object.entries(body).filter(([,v]) => typeof v === "boolean")) };
  const { error } = await db.from("integration_secrets").upsert({
    family_id: auth.session.familyId, key: "ecowitt_widget", value, updated_at: new Date().toISOString(),
  }, { onConflict: "family_id,key" });
  if (error) return NextResponse.json({ error: "save_failed" }, { status: 500 });
  return NextResponse.json({ saved: true, ...value });
}
