import { NextRequest, NextResponse } from "next/server";
import { isFeaturePluginEnabled } from "@/lib/feature-plugin-server";
import { requireSession } from "@/lib/require-session";
import { createAdminClient } from "@/lib/db/server";
import { getEcowittCredentials, fetchEcowittHistory } from "@/lib/ecowitt-provider";

export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "ecowitt"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const days = Number(request.nextUrl.searchParams.get("days") ?? "1");
  if (![1, 7, 30].includes(days)) return NextResponse.json({ error: "invalid_range" }, { status: 400 });
  const sinceDate = new Date(Date.now() - days * 86400_000);
  const since = sinceDate.toISOString();
  // Backfill the selected range from Ecowitt when the local store is still sparse.
  // API retention/resolution limits: 5min/1d, 30min/1w, 4hour/1month.
  const { data: oldest } = await (createAdminClient() as any).from("ecowitt_observations")
    .select("observed_at").eq("family_id", auth.session.familyId).gte("observed_at", since)
    .order("observed_at", { ascending: true }).limit(1).maybeSingle();
  const backfillNeeded = !oldest?.observed_at || new Date(oldest.observed_at).getTime() > sinceDate.getTime() + days * 86400_000 * 0.6;
  if (backfillNeeded) {
    try {
      const credentials = await getEcowittCredentials(auth.session.familyId);
      if (credentials) {
        const cycle = days === 1 ? "5min" : days === 7 ? "30min" : "4hour";
        const historic = await fetchEcowittHistory(credentials, sinceDate, new Date(), cycle);
        const rows = historic.map((point) => ({
          family_id: auth.session.familyId,
          sensor_key: point.key,
          value: point.value,
          unit: point.unit ?? null,
          observed_at: point.observedAt,
        }));
        if (rows.length) {
          await (createAdminClient() as any).from("ecowitt_observations")
            .upsert(rows, { onConflict: "family_id,sensor_key,observed_at", ignoreDuplicates: true });
        }
      }
    } catch (error) {
      // Local observations remain available even if the cloud history endpoint is temporarily down.
      console.warn("Ecowitt history backfill unavailable:", error instanceof Error ? error.message : "unknown");
    }
  }
  const { data, error } = await (createAdminClient() as any).from("ecowitt_observations")
    .select("sensor_key,value,unit,observed_at")
    .eq("family_id", auth.session.familyId)
    .gte("observed_at", since)
    .order("observed_at", { ascending: true })
    .limit(12000);
  if (error) return NextResponse.json({ error: "history_unavailable" }, { status: 500 });
  const rows = data ?? [];
  const keys = [...new Set(rows.map((row: any) => row.sensor_key))];
  return NextResponse.json({
    days, samples: rows, sensors: keys,
    rangeStart: since, rangeEnd: new Date().toISOString(),
    note: rows.length ? null : "history_building",
  }, { headers: { "Cache-Control": "private, no-store" } });
}
