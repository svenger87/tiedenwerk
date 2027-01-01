import { NextRequest, NextResponse } from "next/server";
import { isFeaturePluginEnabled } from "@/lib/feature-plugin-server";
import { requireSession } from "@/lib/require-session";
import { requireSettingsUnlock } from "@/lib/settings-pin";
import {
  deleteEcowittCredentials, ecowittRequest, getEcowittCredentials, saveEcowittCredentials,
  type EcowittCredentials,
} from "@/lib/ecowitt-provider";

export const dynamic = "force-dynamic";

const MAC = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i;

export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "ecowitt"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  try {
    const credentials = await getEcowittCredentials(auth.session.familyId);
    return NextResponse.json({
      configured: !!credentials,
      macHint: credentials ? `••:••:••:${credentials.mac.slice(-8)}` : null,
      stationName: credentials?.station_name ?? null,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "read_failed" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "ecowitt"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const application_key = typeof body?.application_key === "string" ? body.application_key.trim() : "";
  const api_key = typeof body?.api_key === "string" ? body.api_key.trim() : "";
  const mac = typeof body?.mac === "string" ? body.mac.trim() : "";
  if (application_key.length < 16 || application_key.length > 128 ||
      api_key.length < 16 || api_key.length > 128 || !MAC.test(mac)) {
    return NextResponse.json({ error: "invalid_credentials" }, { status: 400 });
  }
  const credentials: EcowittCredentials = { application_key, api_key, mac: mac.toUpperCase() };
  try {
    // Verify credentials and ownership before persisting anything.
    const result = await ecowittRequest<{ list?: Array<{ mac?: string; name?: string }> }>(
      "device/list", credentials, { limit: "100", page: "1" },
    );
    const device = result.data?.list?.find((item) => item.mac?.toUpperCase() === credentials.mac);
    if (!device) return NextResponse.json({ error: "device_not_found" }, { status: 422 });
    credentials.station_name = device.name?.trim() || "Ecowitt-Wetterstation";
    await saveEcowittCredentials(auth.session.familyId, credentials);
    return NextResponse.json({ configured: true, deviceName: credentials.station_name }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "connection_failed";
    return NextResponse.json({ error: message.startsWith("Ecowitt:") ? "ecowitt_rejected" : "connection_failed" }, { status: 422 });
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "ecowitt"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;
  try {
    await deleteEcowittCredentials(auth.session.familyId);
    return NextResponse.json({ configured: false });
  } catch {
    return NextResponse.json({ error: "remove_failed" }, { status: 500 });
  }
}
