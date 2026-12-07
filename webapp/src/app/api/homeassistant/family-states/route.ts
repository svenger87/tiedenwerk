import { NextRequest, NextResponse } from "next/server";
import { getMergedSetting } from "@/lib/integration-secrets";
import type { HomeAssistantSettings, HAEntity } from "@/types/home-assistant";
import { familyMatchesSession, requireSession } from "@/lib/require-session";
import { HA_TOKEN_REJECTED } from "@/lib/ha-connection";
import { getSnapshot, type Snapshot } from "@/lib/ha/snapshot";
import { usedEntityIds, UsedEntitiesUnavailable } from "@/lib/ha/used-entities";
import type { HaState } from "@/lib/home/ha-client";
import { HomeUpstreamError } from "@/lib/home/errors";
import { logApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/**
 * Domains whose attributes are about where someone or something is: a
 * person, a tracker, a zone (zone.home is the house's own position) and a
 * geo_location event. Only the state and the name are passed on.
 */
const PLACING_DOMAINS = new Set(["person", "device_tracker", "zone", "geo_location"]);

/**
 * Attribute keys that carry a position in any other domain: the catalogue
 * takes any entity id, and e.g. a phone's `sensor.*_geocoded_location` has
 * `location: [lat, lon]`. Dropped from every entity.
 */
const PLACING_KEYS = new Set(["latitude", "longitude", "gps_accuracy", "location"]);

function withoutPlacingKeys(attributes: Record<string, unknown>): Record<string, unknown> {
  if (!Object.keys(attributes).some((k) => PLACING_KEYS.has(k))) return attributes;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(attributes)) if (!PLACING_KEYS.has(k)) out[k] = v;
  return out;
}

/**
 * A state as the screens read it — the states route's mapping. A person, a
 * tracker, a zone or a geo_location keeps its name and nothing else; every
 * other entity loses its placing keys. No coordinates leave the server on a
 * screen's poll.
 */
function toEntity(state: HaState): HAEntity {
  const domain = state.entity_id.split(".")[0];
  const friendlyName = state.attributes.friendly_name;
  const name =
    typeof friendlyName === "string" && friendlyName
      ? friendlyName
      : (state.entity_id.split(".")[1] ?? "").replace(/_/g, " ");
  const attributes: HAEntity["attributes"] = PLACING_DOMAINS.has(domain)
    ? typeof friendlyName === "string"
      ? { friendly_name: friendlyName }
      : {}
    : (withoutPlacingKeys(state.attributes) as HAEntity["attributes"]);
  return {
    entity_id: state.entity_id,
    domain,
    name,
    state: state.state,
    attributes,
    last_changed: state.last_changed ?? "",
  };
}

/**
 * GET: the states of the entities this family's screens show, out of the
 * family's shared snapshot. Every screen polls this; it answers only what the
 * family's catalogue, cars, media players and energy settings name
 * (lib/ha/used-entities.ts), never the whole house, and never a position.
 */
export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  const familyId = request.nextUrl.searchParams.get("family_id");
  if (!familyId) {
    return NextResponse.json({ error: "family_id is required" }, { status: 400 });
  }
  if (!familyMatchesSession(auth.session, familyId)) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }

  // Read once per poll, and handed to both readers below.
  const haSettings = await getMergedSetting<HomeAssistantSettings>(familyId, "home_assistant");
  if (!haSettings) {
    return NextResponse.json({ error: "Home Assistant not configured" }, { status: 401 });
  }
  if (!haSettings.url || !haSettings.access_token) {
    return NextResponse.json({ error: "Home Assistant URL or access token not configured" }, { status: 401 });
  }
  const connection = { url: haSettings.url, token: haSettings.access_token };

  let snapshot: Snapshot;
  let used: Set<string>;
  try {
    [snapshot, used] = await Promise.all([
      getSnapshot(familyId, { settings: async () => connection }),
      usedEntityIds(familyId, { settings: haSettings }),
    ]);
  } catch (err) {
    await logApiError("homeassistant/family-states", err);
    if (err instanceof HomeUpstreamError) {
      return NextResponse.json({ error: "Failed to fetch entities from Home Assistant" }, { status: 502 });
    }
    if (err instanceof UsedEntitiesUnavailable) {
      return NextResponse.json({ error: "Could not read which entities are shown" }, { status: 500 });
    }
    return NextResponse.json({ error: "Failed to connect to Home Assistant" }, { status: 500 });
  }

  // A refused token: 502 with its code, as the states route answers it, so a
  // screen can say why rather than show every tile as unreachable.
  if (snapshot.tokenRejected) {
    return NextResponse.json(
      { error: "Home Assistant refused the saved token", code: HA_TOKEN_REJECTED },
      { status: 502 }
    );
  }

  // Filtered into a new list: the snapshot is shared, never changed here.
  const entities = snapshot.states.filter((s) => used.has(s.entity_id)).map(toEntity);
  entities.sort((a, b) => (a.domain !== b.domain ? a.domain.localeCompare(b.domain) : a.name.localeCompare(b.name)));

  return NextResponse.json({ entities, fetchedAt: new Date(snapshot.fetchedAt).toISOString() });
}
