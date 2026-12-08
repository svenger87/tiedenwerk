import type { NextRequest } from "next/server";
import { liveDeps, statisticsHandler } from "@/lib/ha/statistics-handler";
import { fetchHaStatistics } from "@/lib/home/ha-statistics";

// GET: Fetch statistics for entities
// Proxies the household's own Home Assistant with the token stored for that
// family — see the note in ../route.ts. The handler lives in
// lib/ha/statistics-handler.ts so a spec can call it with stubbed
// dependencies. The REST statistics read is the same code path as the
// Integration API's /energy/current.
export async function GET(request: NextRequest) {
  return statisticsHandler(request, { ...liveDeps, fetchStatistics: (r) => fetchHaStatistics(r) });
}
