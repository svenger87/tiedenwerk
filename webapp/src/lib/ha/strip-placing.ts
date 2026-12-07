/**
 * What of a Home Assistant entity's attributes may leave the server on a
 * screen's poll: nothing that places a person or a thing.
 */

/**
 * Domains whose attributes are about where someone or something is: a
 * person, a tracker, a zone (zone.home is the house's own position) and a
 * geo_location event. Only the state and the name are passed on.
 */
export const PLACING_DOMAINS: ReadonlySet<string> = new Set(["person", "device_tracker", "zone", "geo_location"]);

/**
 * Keys that place something, compared after `normalise`: an integration may
 * write `Location` (the iOS companion app), `lat`/`lon`, `GPS Accuracy` or
 * `vertical_accuracy`, and all of them must go.
 */
const PLACING_KEYS = new Set([
  "latitude", "longitude", "lat", "lon", "lng", "long",
  "gpsaccuracy", "location", "coordinates", "coords", "position",
  "altitude", "alt", "verticalaccuracy", "horizontalaccuracy",
  "course", "heading", "bearing", "speed", "geo",
]);

/** Any key containing one of these places something too (`home_latitude`, `gps_fix`, `geolocation_source`). */
const PLACING_PARTS = ["latitude", "longitude", "gps", "coord", "geolocation"];

/** A "lat,lon" pair written as a string, under any key. */
const LAT_LON_STRING = /^\s*-?\d{1,3}\.\d+\s*,\s*-?\d{1,3}\.\d+\s*$/;

/** How deep nested objects are read; anything below is dropped unread. */
const MAX_DEPTH = 4;

function normalise(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isPlacingKey(key: string): boolean {
  const k = normalise(key);
  return PLACING_KEYS.has(k) || PLACING_PARTS.some((part) => k.includes(part));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const DROP = Symbol("drop");

/** The value with everything that places something taken out, or DROP. */
function clean(value: unknown, depth: number): unknown {
  if (typeof value === "string") return LAT_LON_STRING.test(value) ? DROP : value;
  if (Array.isArray(value)) {
    if (!value.some((v) => typeof v === "string" || typeof v === "object")) return value;
    if (depth >= MAX_DEPTH) return DROP;
    const out: unknown[] = [];
    for (const item of value) {
      const c = clean(item, depth + 1);
      if (c !== DROP) out.push(c);
    }
    return out;
  }
  if (isPlainObject(value)) {
    if (depth >= MAX_DEPTH) return DROP;
    return cleanObject(value, depth);
  }
  return value;
}

function cleanObject(attributes: Record<string, unknown>, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(attributes)) {
    if (isPlacingKey(k)) continue;
    const c = clean(v, depth + 1);
    if (c !== DROP) out[k] = c;
  }
  return out;
}

/**
 * The attributes without anything that places a person or a thing: every
 * placing key (any case or spelling, see PLACING_KEYS and PLACING_PARTS), at
 * the top and in nested objects and arrays of objects down to MAX_DEPTH
 * levels (deeper ones are dropped unread), and any "lat,lon" string under
 * whatever key. Always a new object: the input is the family's shared
 * snapshot and is never changed.
 */
export function stripPlacing(attributes: Record<string, unknown>): Record<string, unknown> {
  return cleanObject(attributes, 0);
}

/** The attributes a screen gets for this domain: the name alone for a placing domain, else stripped. */
export function screenAttributes(domain: string, attributes: Record<string, unknown>): Record<string, unknown> {
  if (PLACING_DOMAINS.has(domain)) {
    const friendlyName = attributes.friendly_name;
    return typeof friendlyName === "string" ? { friendly_name: friendlyName } : {};
  }
  return stripPlacing(attributes);
}
