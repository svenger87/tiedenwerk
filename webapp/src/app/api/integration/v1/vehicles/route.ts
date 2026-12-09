import { NextRequest, NextResponse } from "next/server";
import { withIntegrationAuth } from "@/lib/integration-route";
import { logApiError } from "@/lib/api-error";
import { listVehicleStatuses } from "@/lib/vehicles/status";
import { liveVehicleDeps } from "@/lib/vehicles/live-deps";

export const dynamic = "force-dynamic";

/**
 * GET /api/integration/v1/vehicles
 *
 * The family's cars — charge level, range, charging status, a few comfort
 * and security readings — read live from Home Assistant, the same entities
 * the vehicle cards show. Never a location: see `lib/vehicles/status.ts`.
 * Home Assistant failing makes each car `available: false` with a reason;
 * it never fails the request.
 */
export async function GET(request: NextRequest) {
  return withIntegrationAuth(request, "vehicles:read", async (context) => {
    try {
      return NextResponse.json(await listVehicleStatuses(context.familyId, liveVehicleDeps));
    } catch (err) {
      await logApiError("integration/vehicles", err);
      return NextResponse.json({ error: "Could not read the vehicles", code: "internal_error" }, { status: 500 });
    }
  });
}
