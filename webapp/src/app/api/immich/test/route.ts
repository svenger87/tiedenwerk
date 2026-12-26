import { NextRequest, NextResponse } from "next/server";
import { familyMatchesSession, requireSession } from "@/lib/require-session";
import { requireSettingsUnlock } from "@/lib/settings-pin";
import { readImmichAlbums } from "@/lib/immich/album-list";

/**
 * Check an Immich address and API key before they are saved.
 *
 * From the server, because the server is what reads Immich afterwards: the
 * browser may not be able to (an http:// Immich from an https:// board, or
 * Immich's missing CORS headers) although Tiedenwerk can. Behind the settings
 * PIN like saving them is.
 */
export async function POST(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => null)) as {
    family_id?: unknown;
    url?: unknown;
    api_key?: unknown;
  } | null;
  const { family_id: familyId, url, api_key: apiKey } = body ?? {};

  if (typeof familyId !== "string" || typeof url !== "string" || typeof apiKey !== "string" || !familyId || !url || !apiKey) {
    return NextResponse.json({ error: "family_id, url and api_key are required" }, { status: 400 });
  }
  if (!familyMatchesSession(auth.session, familyId)) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;

  const result = await readImmichAlbums(url, apiKey);
  return NextResponse.json(result.ok ? { ok: true, albumCount: result.albums.length } : result);
}
