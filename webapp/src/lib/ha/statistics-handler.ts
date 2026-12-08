import { NextRequest, NextResponse } from "next/server";
import { getMergedSetting } from "@/lib/integration-secrets";
import type { HomeAssistantSettings } from "@/types/home-assistant";
import { homeAssistantBase } from "@/lib/integration-energy";
import type { fetchHaStatistics } from "@/lib/home/ha-statistics";
import { HaStatisticsError } from "@/lib/home/ha-statistics";
import { collectStatistics, parseUnits } from "@/lib/ha/statistics-ws";
import { familyMatchesSession, requireSession } from "@/lib/require-session";
import { isEntityIdList, isHaTimestamp } from "@/lib/ha-ids";

// GET: Fetch statistics for entities
// Proxies the household's own Home Assistant with the token stored for that
// family — see the note in ../route.ts.
export interface StatisticsDeps {
  requireSession: typeof requireSession;
  getSettings: (familyId: string) => Promise<HomeAssistantSettings | null | undefined>;
  collect: typeof collectStatistics;
  fetchStatistics: typeof fetchHaStatistics;
}

export const MAX_STATISTIC_IDS = 20;

/** The dependencies a running server uses, except the REST statistics read (the route names that one). */
export const liveDeps: Omit<StatisticsDeps, "fetchStatistics"> = {
  requireSession,
  getSettings: (familyId) => getMergedSetting<HomeAssistantSettings>(familyId, "home_assistant"),
  collect: collectStatistics,
};

export async function statisticsHandler(request: NextRequest, deps: StatisticsDeps) {
  const auth = await deps.requireSession(request);
  if (!auth.ok) return auth.response;

  const searchParams = request.nextUrl.searchParams;
  const familyId = searchParams.get("family_id");
  const statisticIds = searchParams.get("statistic_ids"); // Comma-separated entity IDs
  const startTime = searchParams.get("start_time"); // ISO datetime
  const endTime = searchParams.get("end_time"); // ISO datetime
  const period = searchParams.get("period") || "hour"; // 5minute, hour, day, week, month

  if (!familyId) {
    return NextResponse.json(
      { error: "family_id is required" },
      { status: 400 }
    );
  }

  if (!familyMatchesSession(auth.session, familyId)) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }

  if (!statisticIds) {
    return NextResponse.json(
      { error: "statistic_ids is required" },
      { status: 400 }
    );
  }

  const ids = statisticIds.split(",").map((id) => id.trim());
  if (!isEntityIdList(ids)) {
    return NextResponse.json({ error: "statistic_ids must be entity ids" }, { status: 400 });
  }
  if (ids.length > MAX_STATISTIC_IDS) {
    return NextResponse.json({ error: `at most ${MAX_STATISTIC_IDS} statistic_ids` }, { status: 400 });
  }

  if (!startTime) {
    return NextResponse.json(
      { error: "start_time is required" },
      { status: 400 }
    );
  }

  // The start time becomes a path segment on the household's Home Assistant
  // (the history fallback in lib/home/ha-statistics.ts), requested with its
  // token: a time, nothing else, or ".." would step out of that endpoint.
  if (!isHaTimestamp(startTime) || (endTime && !isHaTimestamp(endTime))) {
    return NextResponse.json({ error: "start_time and end_time must be ISO 8601 times" }, { status: 400 });
  }

  // Get Home Assistant settings (with secrets merged in) from the database
  const haSettings = await deps.getSettings(familyId);

  if (!haSettings) {
    return NextResponse.json(
      { error: "Home Assistant not configured" },
      { status: 401 }
    );
  }

  if (!haSettings.url || !haSettings.access_token) {
    return NextResponse.json(
      { error: "Home Assistant URL or access token not configured" },
      { status: 401 }
    );
  }

  const base = homeAssistantBase(haSettings.url);
  if (!base) {
    return NextResponse.json({ error: "Failed to connect to Home Assistant" }, { status: 500 });
  }

  // `source=statistics` is the energy charts' opt-in: Home Assistant's
  // long-term statistics over the socket (hourly-compiled, so they lag the
  // live value by up to an hour). Without it this route answers exactly as it
  // always did, from the REST statistics / history path.
  try {
    if (searchParams.get("source") === "statistics") {
      const edges = (searchParams.get("bucket_starts") ?? "")
        .split(",").map(Number).filter((n) => Number.isFinite(n) && n > 0).slice(0, 62);
      const { statistics, source, missing } = await deps.collect({
        base,
        token: haSettings.access_token,
        ids,
        startTime,
        endTime: endTime || undefined,
        period,
        units: parseUnits(searchParams.get("units")),
        edges: edges.length > 0 ? edges : undefined,
      });
      return NextResponse.json({ statistics, source, missing });
    }
    // One code path with the Integration API's /energy/current — see
    // lib/home/ha-statistics.ts. The screens keep what they always had here:
    // redirects followed, 20 s, and no size cap.
    const statistics = await deps.fetchStatistics({
      base,
      token: haSettings.access_token,
      ids,
      startTime,
      endTime: endTime || undefined,
      period,
      timeoutMs: 20_000,
      maxBytes: Number.POSITIVE_INFINITY,
      redirect: "follow",
    });
    return NextResponse.json({ statistics, source: "history" });
  } catch (err) {
    if (err instanceof HaStatisticsError && err.stage !== "connection") {
      console.error("Home Assistant statistics error:", err.stage, err.status);
      return NextResponse.json(
        { error: err.stage === "history" ? "Failed to fetch history for statistics" : "Failed to fetch statistics from Home Assistant" },
        { status: err.status }
      );
    }
    console.error("Error fetching Home Assistant statistics:", err);
    return NextResponse.json(
      { error: "Failed to connect to Home Assistant" },
      { status: 500 }
    );
  }
}
