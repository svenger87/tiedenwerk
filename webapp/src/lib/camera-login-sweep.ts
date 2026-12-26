import { createAdminClient } from "@/lib/db/server";
import { moveCameraLogins } from "@/lib/camera-login";
import { getMergedSettingOrThrow, splitSecrets, upsertSecrets } from "@/lib/integration-secrets";
import { SETTINGS_KEYS } from "@/lib/settings-keys";

const KEY = SETTINGS_KEYS.cameras;

/** One pass over every family's cameras; how many settings were rewritten. */
export async function moveCameraLoginsOnce(): Promise<number> {
  const db = createAdminClient();
  const { data, error } = await db.from("settings").select("family_id, value, updated_at").eq("key", KEY);
  if (error) throw new Error("the camera settings could not be read");
  let moved = 0;
  for (const row of data ?? []) {
    if (moveCameraLogins(row.value) === row.value) continue;
    // The password first, the address second: a server stopped in between
    // still has both, and the next start finishes.
    const { publicValue, secretValue } = splitSecrets(KEY, await getMergedSettingOrThrow(row.family_id, KEY));
    await upsertSecrets(row.family_id, KEY, secretValue ?? {});
    // Only over what was read: a save in the meantime has moved them itself.
    let write = db.from("settings").update({ value: publicValue }).eq("family_id", row.family_id).eq("key", KEY);
    write = row.updated_at === null ? write.is("updated_at", null) : write.eq("updated_at", row.updated_at);
    const { error: writeError } = await write;
    if (writeError) throw new Error("a camera setting could not be saved");
    moved++;
  }
  return moved;
}

/**
 * Once at every server start (instrumentation.ts): a camera address saved
 * with a password in it, before saving moved it (lib/camera-login.ts), gets
 * the same treatment. Until then such a row is already read correctly, so
 * nothing waits for this. The database may still be starting: tried again
 * for a few minutes, then left to the next start.
 */
export async function moveStoredCameraLogins(tries = 10, waitMs = 30_000): Promise<void> {
  for (let i = 1; i <= tries; i++) {
    try {
      const moved = await moveCameraLoginsOnce();
      if (moved > 0) console.log(`[cameras] moved the passwords in ${moved} families' camera addresses to the protected store`);
      return;
    } catch (err) {
      if (i === tries) {
        console.warn("[cameras] camera addresses were not checked for passwords:", err instanceof Error ? err.message : "failed");
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs).unref());
    }
  }
}
