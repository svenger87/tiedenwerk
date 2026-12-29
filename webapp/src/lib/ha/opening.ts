/**
 * Which service calls open the house: unlocking a lock, disarming an alarm,
 * opening a garage door or gate. For the family's "Opening needs the PIN"
 * setting (lib/ha/opening-guard.ts asks for it on the server; the screens use
 * the same rule to put the number pad up straight away). Locking, arming,
 * closing and stopping are never among them.
 *
 * Pure, and small: it is in the browser too.
 */

/** What a cover's `device_class` says when it is a plain window covering. */
const HARMLESS_COVERS: ReadonlySet<string> = new Set(["awning", "blind", "curtain", "damper", "shade", "shutter"]);

/**
 * Is this cover one that nobody walks in through? Only when Home Assistant
 * says so: a garage opener often reports `door`, or no class at all. A blind
 * without a class can be given one there ("Show as").
 */
export function isHarmlessCover(deviceClass: unknown): boolean {
  return typeof deviceClass === "string" && HARMLESS_COVERS.has(deviceClass.trim().toLowerCase());
}

interface Target {
  entity_id: string;
  attributes: Record<string, unknown>;
}

export interface OpeningCall {
  domain: string;
  service: string;
  entity_id?: unknown;
  service_data?: unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const domainOf = (id: string) => id.slice(0, id.indexOf("."));

const OTHER_TARGETS = ["area_id", "device_id", "floor_id", "label_id"] as const;

/** The entities a call names; `unclear` when it also reaches some it does not name. */
export function callTargets(call: OpeningCall): { ids: string[]; unclear: boolean } {
  const data = isObject(call.service_data) ? call.service_data : {};
  const target = isObject(data.target) ? data.target : {};
  const ids: string[] = [];
  let unclear = false;
  for (const value of [call.entity_id, data.entity_id, target.entity_id]) {
    if (value === undefined || value === null || value === "none") continue;
    for (const id of Array.isArray(value) ? value : String(value).split(",")) {
      const text = String(id).trim();
      if (/^[a-z0-9_]+\.[a-z0-9_]+$/.test(text)) ids.push(text);
      else unclear = true;
    }
  }
  for (const key of OTHER_TARGETS) if (data[key] !== undefined || target[key] !== undefined) unclear = true;
  return { ids, unclear: unclear || ids.length === 0 };
}

/** Lowering a door that is open to 80 to 20 is closing it. */
function movesUp(wanted: unknown, current: unknown): boolean {
  const to = typeof wanted === "string" && wanted.trim() !== "" ? Number(wanted) : wanted;
  if (typeof to !== "number" || !Number.isFinite(to)) return true;
  if (to <= 0) return false;
  return typeof current !== "number" || to > current;
}

/**
 * Does this call open something? `stateOf` answers with what Home Assistant
 * reports for an entity; one it does not know counts as something that opens.
 *
 * A scene, a script or an automation is not judged here: what is in it is
 * looked up on the server.
 */
export function opensSomething(call: OpeningCall, stateOf: (entityId: string) => Target | undefined): boolean {
  const { domain, service } = call;
  const data = isObject(call.service_data) ? call.service_data : {};
  if (domain === "lock") return service === "unlock" || service === "open";
  if (domain === "alarm_control_panel") return service === "alarm_disarm";

  /** The covers it moves that somebody could walk in through; one that is not clear counts. */
  const { ids, unclear } = callTargets(call);
  const members = (id: string, seen: string[] = []): string[] => {
    const inside = id.startsWith("group.") && !seen.includes(id) ? stateOf(id)?.attributes.entity_id : undefined;
    return Array.isArray(inside) ? inside.flatMap((m) => members(String(m), [...seen, id])) : [id];
  };
  const all = ids.flatMap((id) => members(id));
  const guarded = all.filter((id) => (domain === "cover" || domainOf(id) === "cover") && !isHarmlessCover(stateOf(id)?.attributes.device_class));

  if (domain === "cover") {
    if (service === "open_cover" || service === "open_cover_tilt" || service === "toggle" || service === "toggle_cover_tilt") {
      return unclear || guarded.length > 0;
    }
    const position =
      service === "set_cover_position" ? (["position", "current_position"] as const)
      : service === "set_cover_tilt_position" ? (["tilt_position", "current_tilt_position"] as const)
      : null;
    if (!position) return false;
    if (unclear) return movesUp(data[position[0]], undefined);
    return guarded.some((id) => movesUp(data[position[0]], stateOf(id)?.attributes[position[1]]));
  }

  // Home Assistant's generic pair goes to each entity's own domain. Which way
  // that turns a lock is not worth guessing at.
  if (domain === "homeassistant" && (service === "turn_on" || service === "turn_off" || service === "toggle")) {
    return guarded.length > 0 || all.some((id) => domainOf(id) === "lock" || domainOf(id) === "alarm_control_panel");
  }
  return false;
}

/** The same call with the settings PIN beside it, which the server takes off again. */
export function withPin<T extends object>(call: T, pin: string): T & { pin: string } {
  return { ...call, pin };
}

/** The scenes, scripts and automations a call runs, whose content decides. */
export function runsOf(call: OpeningCall): string[] {
  const { domain, service } = call;
  const { ids } = callTargets(call);
  if (domain === "script" && !["turn_on", "turn_off", "toggle", "reload"].includes(service)) return [`script.${service}`];
  const runs =
    (domain === "scene" && service === "turn_on") ||
    (domain === "script" && (service === "turn_on" || service === "toggle")) ||
    (domain === "automation" && service === "trigger") ||
    (domain === "homeassistant" && (service === "turn_on" || service === "toggle"));
  if (!runs) return [];
  return ids.filter((id) => ["scene", "script"].includes(domainOf(id)) || (domain === "automation" && domainOf(id) === "automation"));
}
