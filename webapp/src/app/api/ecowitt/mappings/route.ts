import { NextRequest, NextResponse } from "next/server";
import { isFeaturePluginEnabled } from "@/lib/feature-plugin-server";
import { requireSession } from "@/lib/require-session";
import { createAdminClient } from "@/lib/db/server";

export const dynamic = "force-dynamic";
const ROLES = new Set(["outdoor","indoor","garden_hut","temperature_humidity","rain","wind","solar_uv","lightning","battery","custom","unassigned"]);

export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "ecowitt"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const { data, error } = await (createAdminClient() as any).from("ecowitt_sensor_mappings")
    .select("sensor_key,display_name,role,show_on_widget,updated_at").eq("family_id", auth.session.familyId);
  if (error) return NextResponse.json({ error: "read_failed" }, { status: 500 });
  return NextResponse.json({ mappings: data ?? [] }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PUT(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "ecowitt"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const body = await request.json().catch(() => null);
  const items = Array.isArray(body?.mappings) ? body.mappings : [];
  if (items.length > 200) return NextResponse.json({ error: "too_many_mappings" }, { status: 400 });
  const rows = [];
  for (const item of items) {
    if (!item || typeof item.sensor_key !== "string" || item.sensor_key.length > 300 ||
        typeof item.display_name !== "string" || !item.display_name.trim() || item.display_name.length > 80 ||
        !ROLES.has(item.role) || (item.show_on_widget !== undefined && typeof item.show_on_widget !== "boolean")) return NextResponse.json({ error: "invalid_mapping" }, { status: 400 });
    rows.push({
      family_id: auth.session.familyId,
      sensor_key: item.sensor_key,
      display_name: item.display_name.trim(),
      role: item.role,
      show_on_widget: item.show_on_widget === true,
      updated_at: new Date().toISOString(),
    });
  }
  if (rows.length) {
    const { error } = await (createAdminClient() as any).from("ecowitt_sensor_mappings")
      .upsert(rows, { onConflict: "family_id,sensor_key" });
    if (error) return NextResponse.json({ error: "save_failed" }, { status: 500 });
  }
  return NextResponse.json({ saved: rows.length });
}
