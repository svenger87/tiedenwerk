/**
 * "Also ask for the PIN for…" (Settings → Home Assistant → Opening needs the
 * PIN): the entities a family names because Tiedenwerk cannot tell that they
 * open something, such as a switch that drives a gate or a script that opens
 * with a shell command. Stored under SETTINGS_KEYS.haPinEntities as a plain
 * list of entity ids; the server asks (lib/ha/opening-guard.ts).
 */

import { PIN_ENTITY_DOMAINS } from "@/lib/ha/opening";

export const MAX_PIN_ENTITIES = 100;

const ENTITY = new RegExp(`^(?:${PIN_ENTITY_DOMAINS.join("|")})\\.[a-z0-9_]{1,240}$`);

export const mayBePinEntity = (id: unknown): id is string => typeof id === "string" && ENTITY.test(id);

/** Whether a value can be stored: each entity once, and every one of a kind the server watches. */
export function isPinEntities(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_PIN_ENTITIES && value.every(mayBePinEntity) && new Set(value).size === value.length;
}

/** What is left of a list a restored backup may have damaged: always one that can be stored. */
export function parsePinEntities(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter(mayBePinEntity))].slice(0, MAX_PIN_ENTITIES) : [];
}
