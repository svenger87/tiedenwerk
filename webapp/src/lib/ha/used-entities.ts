/**
 * The Home Assistant entities a family's screens actually show, so the
 * screens' poll (`/api/homeassistant/family-states`) answers those and not
 * every entity of the house.
 *
 * The sources, each the same list a screen asks Home Assistant for:
 *
 * - The catalogue: `catalogue_items` rows of kind `ha_entity` (room screen,
 *   Home menu, the lights button; lib/home/catalogue.ts).
 * - The cars: every `vehicles` row's config, by the readings key list
 *   (`vehicleEntityIds`, plugins/vehicles/readings.ts), plus the generic
 *   driver's legacy `range` key. Both drivers, the dashboard card and the
 *   designed Home's and screensaver's vehicles widgets read these.
 * - The media players: each `media_players` row's `config.entity_id`
 *   (hooks/use-media-player-state.ts; the designed Home's media widget).
 * - The `home_assistant` setting:
 *   - `energy_config`, by `energySensorIds` (lib/integration-energy.ts): the
 *     energy dashboard and the screensaver's energy widget. Its
 *     `power_chart_entities` / `energy_chart_entities` are included too: they
 *     name entities, and whether a chart ever shows their current state could
 *     not be told for certain — an extra entity costs bytes, a missing one a
 *     blank.
 *   - `tesla_config`, the legacy single-car config the screensaver's Tesla
 *     line still reads (hooks/use-screensaver-data.ts).
 *   - `dashboards[].cards[]` and the older `dashboard_cards`, the legacy
 *     dashboards. The Home menu (components/floating-lights-fab.tsx) no
 *     longer offers their light cards — it reads the catalogue alone — so
 *     these are kept only until nothing else is shown to read them.
 *
 * The designed Home's boxes and the designed screensaver's widgets
 * (`layouts.home` / `layouts.screensaver`, lib/layouts/types.ts) name no
 * entities themselves: their options carry a person or an alignment only. The
 * widgets among them that show Home Assistant (vehicles, energy, media) read
 * the sources above.
 *
 * Kept per family for SNAPSHOT_MAX_AGE_MS on `globalThis`, like the snapshot,
 * and dropped by `invalidateUsedEntities` when a route writes a source.
 */

import { createAdminClient } from "@/lib/db/server";
import { ENTITY_ID } from "@/lib/home/policy";
import { SNAPSHOT_MAX_AGE_MS } from "@/lib/ha/snapshot";
import { SETTINGS_KEYS } from "@/lib/settings-keys";
import { energySensorIds, type EnergySensorConfig } from "@/lib/integration-energy";
import { VEHICLE_ENTITY_KEYS, vehicleEntityIds, type VehicleEntityConfig } from "@/plugins/vehicles/readings";

/** The rows the sources are read from; `settings` comes separately. */
export interface UsedEntityRows {
  catalogue: unknown[];
  vehicles: unknown[];
  mediaPlayers: unknown[];
}

export interface UsedEntityDeps {
  /** The family's rows; the server reads them from the database. */
  query?: (familyId: string) => Promise<UsedEntityRows>;
  /**
   * The family's `home_assistant` setting when the caller already has it
   * (the route has loaded it to reach Home Assistant). `null` = none;
   * absent = read here.
   */
  settings?: unknown;
  now?: () => number;
}

/** Large enough for any household; bounds one read. */
const MAX_ROWS = 1000;
const MAX_ENTITY_ID = 255;

export class UsedEntitiesUnavailable extends Error {
  constructor() {
    super("the family's used entities could not be read");
    this.name = "UsedEntitiesUnavailable";
  }
}

interface Entry {
  ids?: Set<string>;
  at?: number;
  inflight?: Promise<Set<string>>;
}

const g = globalThis as { __tiedenwerkHaUsedEntities?: Map<string, Entry> };
const cache: Map<string, Entry> = (g.__tiedenwerkHaUsedEntities ??= new Map());

/** Drop the family's used set; the next poll reads the sources again. */
export function invalidateUsedEntities(familyId: string): void {
  cache.delete(familyId);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function add(ids: Set<string>, id: unknown): void {
  if (typeof id === "string" && id.length <= MAX_ENTITY_ID && ENTITY_ID.test(id)) ids.add(id);
}

async function readRows(familyId: string): Promise<UsedEntityRows> {
  const db = createAdminClient();
  const [catalogue, vehicles, mediaPlayers] = await Promise.all([
    db.from("catalogue_items").select("family_id, kind, entity_id").eq("family_id", familyId).eq("kind", "ha_entity").limit(MAX_ROWS),
    db.from("vehicles").select("config").eq("family_id", familyId).limit(MAX_ROWS),
    db.from("media_players").select("config").eq("family_id", familyId).limit(MAX_ROWS),
  ]);
  if (catalogue.error || vehicles.error || mediaPlayers.error) throw new UsedEntitiesUnavailable();
  return { catalogue: catalogue.data ?? [], vehicles: vehicles.data ?? [], mediaPlayers: mediaPlayers.data ?? [] };
}

async function readSettings(familyId: string): Promise<unknown> {
  const db = createAdminClient();
  const { data, error } = await db
    .from("settings")
    .select("value")
    .eq("family_id", familyId)
    .eq("key", SETTINGS_KEYS.homeAssistant)
    .maybeSingle();
  if (error) throw new UsedEntitiesUnavailable();
  return (data as { value?: unknown } | null)?.value ?? null;
}

/** Every key a car's config can name an entity under: the readings keys and the generic driver's legacy `range`. */
function carIds(ids: Set<string>, config: unknown): void {
  if (!isObject(config)) return;
  const slots: Record<string, unknown> = {};
  for (const key of VEHICLE_ENTITY_KEYS) slots[key] = config[key];
  for (const id of vehicleEntityIds(slots as VehicleEntityConfig)) add(ids, id);
  add(ids, config.range);
}

/** Rows and setting → the set. Pure; the family is re-checked on catalogue rows as the query filters on it. */
export function collectUsedEntityIds(familyId: string, rows: UsedEntityRows, settings: unknown): Set<string> {
  const ids = new Set<string>();

  for (const row of rows.catalogue) {
    if (isObject(row) && row.family_id === familyId && row.kind === "ha_entity") add(ids, row.entity_id);
  }
  for (const row of rows.vehicles) {
    if (isObject(row)) carIds(ids, row.config);
  }
  for (const row of rows.mediaPlayers) {
    if (isObject(row) && isObject(row.config)) add(ids, row.config.entity_id);
  }

  if (isObject(settings)) {
    const energy = settings.energy_config;
    if (isObject(energy)) {
      for (const id of energySensorIds(energy as EnergySensorConfig).values()) add(ids, id);
      for (const list of [energy.power_chart_entities, energy.energy_chart_entities]) {
        if (!Array.isArray(list)) continue;
        for (const item of list) if (isObject(item)) add(ids, item.entity_id);
      }
    }
    carIds(ids, settings.tesla_config);
    const cards: unknown[] = [];
    if (Array.isArray(settings.dashboards)) {
      for (const d of settings.dashboards) if (isObject(d) && Array.isArray(d.cards)) cards.push(...d.cards);
    }
    if (Array.isArray(settings.dashboard_cards)) cards.push(...settings.dashboard_cards);
    for (const card of cards) if (isObject(card)) add(ids, card.entity_id);
  }

  return ids;
}

/**
 * The entity ids this family's screens use, at most SNAPSHOT_MAX_AGE_MS old.
 * Throws `UsedEntitiesUnavailable` when the database cannot be read; a
 * failure is not kept.
 */
export async function usedEntityIds(familyId: string, deps: UsedEntityDeps = {}): Promise<Set<string>> {
  const now = deps.now ?? Date.now;
  let entry = cache.get(familyId);
  if (entry?.ids && entry.at !== undefined && now() - entry.at < SNAPSHOT_MAX_AGE_MS) return entry.ids;
  if (entry?.inflight) return entry.inflight;

  if (!entry) {
    entry = {};
    cache.set(familyId, entry);
  }
  const current = entry;
  const query = deps.query ?? readRows;
  const inflight = (async () => {
    try {
      const at = now();
      const [rows, settings] = await Promise.all([
        query(familyId),
        "settings" in deps ? Promise.resolve(deps.settings) : readSettings(familyId),
      ]);
      const ids = collectUsedEntityIds(familyId, rows, settings);
      // Written to this entry only: if it was invalidated meanwhile, the
      // result goes nowhere and the next caller reads again.
      current.ids = ids;
      current.at = at;
      return ids;
    } finally {
      current.inflight = undefined;
    }
  })();
  current.inflight = inflight;
  return inflight;
}
