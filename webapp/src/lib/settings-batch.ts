import type { createClient } from "@/lib/db/client";

/**
 * The settings a screen reads, asked for together.
 *
 * Each `useSetting` is a query of its own, so that a change to one setting
 * reads that one again. Read one request at a time, though, a page load asked
 * for fifteen to thirty of them, on plain http over the five connections the
 * browser has left beside the live stream. The reads that start at the same
 * moment go out as one request here, and each query gets its own answer.
 *
 * A request that fails fails for every setting in it; each query then retries
 * as it always did, and those retries meet here again.
 */

type Db = ReturnType<typeof createClient>;

/** Long enough for everything one render mounts, too short to see. */
const COLLECT_MS = 10;

interface Waiting {
  resolve: (row: { value: unknown } | null) => void;
  reject: (error: unknown) => void;
}

/** By family: what is being collected for the next request. */
const collecting = new Map<string, Map<string, Waiting[]>>();

async function send(db: Db, familyId: string): Promise<void> {
  const batch = collecting.get(familyId);
  collecting.delete(familyId);
  if (!batch) return;
  try {
    const { data, error } = await db
      .from("settings")
      .select("key,value")
      .eq("family_id", familyId)
      .in("key", [...batch.keys()]);
    if (error) throw error;
    const rows = new Map((data ?? []).map((row) => [row.key, row]));
    for (const [key, waiting] of batch) for (const { resolve } of waiting) resolve(rows.get(key) ?? null);
  } catch (error) {
    for (const waiting of batch.values()) for (const { reject } of waiting) reject(error);
  }
}

/** One setting's stored value, or `defaultValue` when the family has no row for it. */
export async function readSettingTogether<T>(db: Db, familyId: string, key: string, defaultValue: T): Promise<T> {
  const row = await new Promise<{ value: unknown } | null>((resolve, reject) => {
    let batch = collecting.get(familyId);
    if (!batch) {
      batch = new Map();
      collecting.set(familyId, batch);
      setTimeout(() => void send(db, familyId), COLLECT_MS);
    }
    batch.set(key, [...(batch.get(key) ?? []), { resolve, reject }]);
  });
  return row ? (row.value as T) : defaultValue;
}
