import { NextRequest, NextResponse } from "next/server";
import { getMergedSetting } from "@/lib/integration-secrets";
import type { HomeAssistantSettings, HAEntity } from "@/types/home-assistant";
import { familyMatchesSession, requireSession } from "@/lib/require-session";
import { HA_TOKEN_REJECTED } from "@/lib/ha-connection";
import { getSnapshot, type Snapshot } from "@/lib/ha/snapshot";
import type { HaState } from "@/lib/home/ha-client";
import { HomeUpstreamError } from "@/lib/home/errors";

// GET: Fetch all entities or filter by domain
// Proxies the household's own Home Assistant with the token stored for that
// family — see the note in ../route.ts.
export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  const searchParams = request.nextUrl.searchParams;
  const familyId = searchParams.get("family_id");
  const domain = searchParams.get("domain"); // Optional: filter by domain (e.g., "sensor", "light")
  const entityIds = searchParams.get("entity_ids"); // Optional: comma-separated entity IDs

  if (!familyId) {
    return NextResponse.json(
      { error: "family_id is required" },
      { status: 400 }
    );
  }

  if (!familyMatchesSession(auth.session, familyId)) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }

  // Get Home Assistant settings (with secrets merged in) from the database
  const haSettings = await getMergedSetting<HomeAssistantSettings>(familyId, "home_assistant");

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

  // The family's shared snapshot of Home Assistant's states (at most 5 s
  // old), the one the assistant and the attention run read too: every
  // screen polling this route costs Home Assistant one request per family,
  // not one each.
  let snapshot: Snapshot;
  try {
    snapshot = await getSnapshot(familyId);
  } catch (err) {
    console.error("Error fetching Home Assistant entities:", err);
    if (err instanceof HomeUpstreamError) {
      return NextResponse.json(
        { error: "Failed to fetch entities from Home Assistant" },
        { status: 502 }
      );
    }
    return NextResponse.json(
      { error: "Failed to connect to Home Assistant" },
      { status: 500 }
    );
  }

  // Home Assistant refused the saved token (revoked, or the user it
  // belonged to was removed). Not passed through as a 401: this route's
  // own 401 means "nothing configured", and the room screen read the
  // pass-through that way — every tile "Not reachable", no word why.
  if (snapshot.tokenRejected) {
    return NextResponse.json(
      { error: "Home Assistant refused the saved token", code: HA_TOKEN_REJECTED },
      { status: 502 }
    );
  }

  // Filtered into a new list: the snapshot is shared, never changed here.
  let states: HaState[] = snapshot.states;

  // Filter by domain if specified
  if (domain) {
    states = states.filter((state) => state.entity_id.startsWith(`${domain}.`));
  }

  // Filter by specific entity IDs if specified
  if (entityIds) {
    const ids = entityIds.split(",").map((id) => id.trim());
    states = states.filter((state) => ids.includes(state.entity_id));
  }

  // Transform to simplified entity format
  const entities: HAEntity[] = states.map((state) => {
    const friendlyName = state.attributes.friendly_name;
    return {
      entity_id: state.entity_id,
      domain: state.entity_id.split(".")[0],
      name: typeof friendlyName === "string" && friendlyName
        ? friendlyName
        : (state.entity_id.split(".")[1] ?? "").replace(/_/g, " "),
      state: state.state,
      attributes: state.attributes as HAEntity["attributes"],
      last_changed: state.last_changed ?? "",
    };
  });

  // Sort by domain and then by name
  entities.sort((a, b) => {
    if (a.domain !== b.domain) {
      return a.domain.localeCompare(b.domain);
    }
    return a.name.localeCompare(b.name);
  });

  return NextResponse.json({ entities });
}
