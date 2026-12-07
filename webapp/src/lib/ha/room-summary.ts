/**
 * What a room says about itself in its heading: which lamps are on, how warm
 * it is, how many things stand open, whether anyone is moving.
 *
 * Read from the states the tiles show — guesses included — so the heading
 * and the tiles under it never disagree for the length of a poll.
 */
import type { HAEntity } from "@/types/home-assistant";
import { formatEntityReading, readEntity } from "@/lib/ha/reading";

export interface RoomSummary {
  /** `light.*` entities that are on; "All off" turns exactly these off. */
  lightsOn: string[];
  /** The first temperature sensor with a reading, formatted; null for none. */
  temperature: string | null;
  /**
   * Doors, windows, garage doors and openings that are open, and covers that
   * are a door, garage door, gate or window. A raised blind, shade, awning or
   * curtain is not "open" in the sense the heading means.
   */
  openCount: number;
  /** Any motion, occupancy or presence sensor on. */
  motion: boolean;
  /**
   * `switch.*` entities that are on *and* that the family ticked into "All
   * off" in Settings. Never a switch by default: they are often the plug of
   * a freezer or a router.
   */
  switchesOn: string[];
}

const OPENING_CLASSES = new Set(["door", "window", "garage_door", "opening"]);
/** Cover device classes that close off the house; the rest (blinds, shades, awnings…) only shade it. */
const OPENING_COVER_CLASSES = new Set(["door", "garage", "gate", "window"]);
const MOTION_CLASSES = new Set(["motion", "occupancy", "presence"]);

const domainOf = (entityId: string) => entityId.split(".")[0];

/**
 * `allOffSwitches`: the switch entity ids the family ticked into "All off"
 * (catalogue `all_off`); an id in it that is not a switch is ignored.
 */
export function roomSummary(
  entities: readonly HAEntity[],
  locale: string,
  allOffSwitches: ReadonlySet<string> = new Set(),
): RoomSummary {
  const lightsOn: string[] = [];
  const switchesOn: string[] = [];
  let temperature: string | null = null;
  let openCount = 0;
  let motion = false;

  for (const entity of entities) {
    const domain = domainOf(entity.entity_id);
    const deviceClass = entity.attributes?.device_class;
    // `unavailable` and `unknown` are neither on nor open: the exact match
    // on "on"/"open" is what keeps an unreachable lamp (or a ticked switch
    // that cannot be reached) out of "All off".
    if (domain === "light" && entity.state === "on") {
      lightsOn.push(entity.entity_id);
    } else if (domain === "switch" && entity.state === "on") {
      if (allOffSwitches.has(entity.entity_id)) switchesOn.push(entity.entity_id);
    } else if (domain === "sensor" && deviceClass === "temperature" && temperature === null) {
      const reading = readEntity(entity);
      if (reading.kind === "number") temperature = formatEntityReading(reading, { locale });
    } else if (domain === "binary_sensor" && entity.state === "on" && typeof deviceClass === "string") {
      if (OPENING_CLASSES.has(deviceClass)) openCount += 1;
      else if (MOTION_CLASSES.has(deviceClass)) motion = true;
    } else if (domain === "cover" && entity.state === "open" && typeof deviceClass === "string" && OPENING_COVER_CLASSES.has(deviceClass)) {
      openCount += 1;
    }
  }

  return { lightsOn, temperature, openCount, motion, switchesOn };
}
