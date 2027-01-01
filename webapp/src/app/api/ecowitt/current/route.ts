import { NextRequest, NextResponse } from "next/server";
import { isFeaturePluginEnabled } from "@/lib/feature-plugin-server";
import { requireSession } from "@/lib/require-session";
import { getEcowittCredentials, fetchEcowittCurrent } from "@/lib/ecowitt-provider";
import { storeEcowittSnapshot, getEcowittMappings } from "@/lib/ecowitt-storage";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "ecowitt"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  try {
    const credentials = await getEcowittCredentials(auth.session.familyId);
    if (!credentials) return NextResponse.json({ configured: false });
    const data = await fetchEcowittCurrent(credentials);
    await storeEcowittSnapshot(auth.session.familyId, data);
    const mappings = await getEcowittMappings(auth.session.familyId);
    const mappingByKey = new Map<string, any>(mappings.map((item: any) => [item.sensor_key, item]));
    const presentKeys = new Set(data.fields.map((field) => field.key));
    const staleMinutesRaw = Number(process.env.ECOWITT_SENSOR_STALE_MINUTES ?? "30");
    const staleMinutes = Number.isFinite(staleMinutesRaw) ? Math.min(1440, Math.max(5, staleMinutesRaw)) : 30;
    const batteryLowRaw = Number(process.env.ECOWITT_BATTERY_LOW_PERCENT ?? "20");
    const batteryLowPercent = Number.isFinite(batteryLowRaw) ? Math.min(50, Math.max(1, batteryLowRaw)) : 20;
    const enrichedFields = [
      ...data.fields.map((field) => {
        const isGardenHutChannel = /temp.*(?:ch|channel)[._ -]?1(?:[._-]|$)/i.test(field.key) ||
          /temp_and_humidity_ch1/i.test(field.key);
        return {
        ...field,
        displayName: mappingByKey.get(field.key)?.display_name ?? (isGardenHutChannel ? "Gartenhütte" : field.key),
        role: mappingByKey.get(field.key)?.role ?? (/(battery|voltage|capacitor)/i.test(field.key) ? "battery" : isGardenHutChannel ? "garden_hut" : "unassigned"),
        category: mappingByKey.get(field.key)?.role === "battery" || /(battery|voltage|capacitor)/i.test(field.key) ? "battery" : "weather",
        health: field.time && Number.isFinite(Number(field.time))
          ? (Date.now() - Number(field.time) * 1000 > staleMinutes * 60_000 ? "stale" : "ok")
          : "unknown",
        batteryLow: (mappingByKey.get(field.key)?.role === "battery" || /(battery|voltage|capacitor)/i.test(field.key)) && field.unit?.trim() === "%" && field.value <= batteryLowPercent,
      };
      }),
      ...mappings.filter((item: any) => !presentKeys.has(item.sensor_key)).map((item: any) => ({
        key: item.sensor_key, value: null, displayName: item.display_name, role: item.role,
        category: item.role === "battery" || /(battery|voltage|capacitor)/i.test(item.sensor_key) ? "battery" : "weather",
        health: "missing", batteryLow: false,
      })),
    ];
    return NextResponse.json({ configured: true, data: { ...data, fields: enrichedFields } }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return NextResponse.json({ error: "ecowitt_unavailable" }, { status: 502 });
  }
}
