import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/require-session";
import { requireSettingsUnlock } from "@/lib/settings-pin";
import { getSnapshot } from "@/lib/ha/snapshot";
import { HomeUnavailable, HomeUpstreamError } from "@/lib/home/errors";
import { apiError, logApiError } from "@/lib/api-error";
import { haStationEntities } from "@/lib/weather-station/drivers/home-assistant";
import type { StationRefusal } from "@/lib/weather-station/settings-answer";

export const dynamic = "force-dynamic";

const refuse = (error: StationRefusal) => NextResponse.json({ error }, { status: 400 });

/**
 * GET: the Home Assistant sensors a weather station can be put together from,
 * each with the measures its kind and unit fit, and the likeliest per measure
 * (HaStationEntities). Behind the settings PIN. Only sensors that measure
 * weather or a battery are listed, and no attribute but name and unit.
 */
export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;
  try {
    const snapshot = await getSnapshot(auth.session.familyId);
    if (snapshot.tokenRejected) return refuse("refused");
    return NextResponse.json(haStationEntities(snapshot.states));
  } catch (err) {
    if (err instanceof HomeUnavailable) return refuse("not_connected");
    if (err instanceof HomeUpstreamError) return refuse("unreachable");
    await logApiError("weather station entities", err);
    return apiError("could not read the sensors", "internal_error");
  }
}
