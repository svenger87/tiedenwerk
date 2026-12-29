import { NextRequest, NextResponse } from "next/server";
import { requireSession, familyMatchesSession } from "@/lib/require-session";
import { requireSettingsUnlock } from "@/lib/settings-pin";
import { getStoredSecrets, upsertSecrets, deleteSecrets } from "@/lib/integration-secrets";
import { SETTINGS_KEYS } from "@/lib/settings-keys";
import { MusicSocket, disconnect } from "@/plugins/media/server/socket";
import { credentials, speakers } from "@/plugins/media/server/native";
import { z } from "zod";
const key = SETTINGS_KEYS.musicAssistant;
const input = z.strictObject({
  url: credentials.shape.url,
  token: credentials.shape.token.optional(),
  save: z.boolean(),
});
async function settings(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!familyMatchesSession(auth.session, request.nextUrl.searchParams.get("family_id"))) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;
  const family = auth.session.familyId;
  try {
    if (request.method === "DELETE") {
      await deleteSecrets(family, key);
      disconnect(family);
      return NextResponse.json({ ok: true });
    }
    const saved = credentials.safeParse(await getStoredSecrets(family, key)).data;
    if (request.method === "GET") return NextResponse.json({ url: saved?.url ?? "" });
    const parsed = input.parse(await request.json());
    // A saved token must never follow a change of destination.
    const config = credentials.parse({
      url: new URL(parsed.url).origin,
      token: parsed.token ?? (parsed.url === saved?.url ? saved.token : undefined),
    });
    const socket = new MusicSocket(config);
    try {
      const players = speakers(await socket.players()).map((p) => ({ id: p.player_id, name: p.name, server_id: socket.serverId }));
      if (parsed.save) {
        await upsertSecrets(family, key, config);
        disconnect(family);
      }
      return NextResponse.json({ players, url: config.url });
    } finally {
      socket.close();
    }
  } catch {
    return NextResponse.json({ error: "connection_failed" }, { status: 400 });
  }
}
export { settings as GET, settings as POST, settings as DELETE };
