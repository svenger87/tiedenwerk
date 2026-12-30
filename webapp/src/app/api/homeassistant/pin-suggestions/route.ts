import { NextRequest, NextResponse } from "next/server";
import { haWebSocketCommands } from "@/lib/ha-websocket";
import { hasBlindStep } from "@/lib/ha/script-steps";
import { getSnapshot } from "@/lib/ha/snapshot";
import { haConnection } from "@/lib/home/ha-client";
import { familyMatchesSession, requireSession } from "@/lib/require-session";
import { requireSettingsUnlock } from "@/lib/settings-pin";

export const dynamic = "force-dynamic";

/** More scripts than any household has; bounds what one request asks for. */
const MAX_SCRIPTS = 200;

/**
 * GET: the scripts with a step whose effect Tiedenwerk cannot see (a shell or
 * REST command, MQTT, an event), for the hint beside "Also ask for the PIN
 * for…" (components/settings/pin-entities.tsx). Their content stays on the
 * server; behind the settings PIN like the list itself, so a shared screen
 * cannot find out which script is worth a try.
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
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;

  try {
    const { base, token } = await haConnection(familyId, {});
    const { states } = await getSnapshot(familyId);
    const ids = states.map((s) => s.entity_id).filter((id) => id.startsWith("script.")).slice(0, MAX_SCRIPTS);
    if (ids.length === 0) return NextResponse.json({ scripts: [] });
    const answers = await haWebSocketCommands(base.toString(), token, ids.map((entity_id) => ({ type: "script/config", entity_id })));
    const scripts = ids.filter((_, i) => hasBlindStep((answers[i] as { config?: unknown } | null)?.config));
    return NextResponse.json({ scripts });
  } catch (error) {
    // The class only: a message may hold Home Assistant's address.
    console.warn("[homeassistant/pin-suggestions] could not look into the scripts:", error instanceof Error ? error.name : "unknown error");
    return NextResponse.json({ error: "the scripts could not be read" }, { status: 502 });
  }
}
