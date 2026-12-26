import { NextRequest, NextResponse } from "next/server";
import { getMergedSetting } from "@/lib/integration-secrets";
import { familyMatchesSession, requireSession } from "@/lib/require-session";
import { readImmichAlbums } from "@/lib/immich/album-list";

interface ImmichSettings {
  url: string;
  api_key: string;
  selected_album?: string;
}

// GET: Fetch albums from Immich
// Proxies the family's own Immich server using the API key stored for them,
// so the family id in the query decided whose photo library got read.
export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  const searchParams = request.nextUrl.searchParams;
  const familyId = searchParams.get("family_id");

  if (!familyId) {
    return NextResponse.json(
      { error: "family_id is required" },
      { status: 400 }
    );
  }

  if (!familyMatchesSession(auth.session, familyId)) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }

  // Get Immich settings (with secrets merged in) from the database
  const immichSettings = await getMergedSetting<ImmichSettings>(familyId, "immich");

  if (!immichSettings) {
    return NextResponse.json(
      { error: "Immich not configured" },
      { status: 401 }
    );
  }

  if (!immichSettings.url || !immichSettings.api_key) {
    return NextResponse.json(
      { error: "Immich URL or API key not configured" },
      { status: 401 }
    );
  }

  const result = await readImmichAlbums(immichSettings.url, immichSettings.api_key);
  if (!result.ok) {
    return NextResponse.json({ error: "Failed to fetch albums from Immich", reason: result.reason }, { status: 502 });
  }
  return NextResponse.json({ albums: result.albums });
}
