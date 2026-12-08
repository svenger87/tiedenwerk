/**
 * One check, for every way a command reaches Home Assistant: may this service
 * call go, given the family's cars?
 *
 * A car's lock, climate, charge switch and any other commandable entity its
 * config names (plugins/vehicles/config.ts, `vehicleControlEntityIds`) take
 * commands only while the household has switched control on for that car
 * (`allow_control`). Owner decisions, 2026-12-07: the server refuses, not
 * only the screens' buttons; and the assistant is bound by it as the screens
 * are. So both the screens' service route
 * (app/api/homeassistant/services/route.ts) and the Integration API's Home
 * Assistant client (lib/home/ha-client.ts, `callHaService`, which the
 * assistant's direct and confirmed actions both go through) call this.
 *
 * Only the given family's cars are read, and only when the call could reach
 * a commandable domain at all; cars that cannot be read are not permission.
 *
 * Beyond the entities a car's config names, a car with control off refuses
 * every entity of its own Home Assistant device(s) — the devices of its
 * body, tyres, odometer and range, and of its charging entities when the
 * car's own integration made them; never a wallbox's, a home battery's or a
 * phone's (plugins/vehicles/config.ts `vehicleDeviceIds`) — in a commandable
 * domain:
 * the horn, sentry mode, the charge-port door, an unconfigured frunk, seat
 * heaters, a firmware update. Which entities those are comes from the
 * family's entity registry (lib/vehicles/device-registry.ts), read only when
 * a car of the family has control off and the call names nothing the config
 * already refuses. When it cannot be read, the configured entities are still
 * refused, and so is a call aimed at an area, a device, a floor, a label,
 * "all" or a group while a car with control off holds a guard; everything
 * else goes, as before.
 */

import { createAdminClient } from "@/lib/db/server";
import {
  mayReachVehicleControl,
  normaliseVehicleConfig,
  payloadHasControlCharacter,
  serviceCallReach,
  vehicleRefusingCommand,
  type EntityDevices,
} from "@/plugins/vehicles/config";
import { familyEntityDevices } from "@/lib/vehicles/device-registry";

/** A `vehicles` row, as much of it as the check needs. */
export interface GuardVehicleRow {
  nickname?: unknown;
  config?: unknown;
}

export type VehicleCommandVerdict =
  | { ok: true }
  /** A car with control off would receive the command. `nickname` names it, for the refusal. */
  | { ok: false; reason: "control_off"; nickname: string | null }
  /** The family's cars could not be read, so whether it may go is not known. */
  | { ok: false; reason: "unavailable" }
  /** A control character somewhere in the payload: never sent, the cars are not read. */
  | { ok: false; reason: "invalid" }
  /** A service of the `group` domain: never sent (see GROUP_DOMAIN). */
  | { ok: false; reason: "group" };

/**
 * The `group` domain's services (group.set, group.remove, group.reload) are
 * refused whole, from the screens and the assistant. Home Assistant expands an
 * old-style group on its own side, so `group.set` can make a group hold the
 * car's lock under a name the guard cannot connect to the car, and a later
 * command to the group reaches it. No screen calls them.
 */
const GROUP_DOMAIN = "group";

/** Large enough for any household; bounds the read. */
const MAX_VEHICLES = 1000;

/** The family's cars. Throws when they cannot be read. */
export async function loadFamilyVehicles(familyId: string): Promise<GuardVehicleRow[]> {
  const { data, error } = await createAdminClient()
    .from("vehicles")
    .select("nickname, config")
    .eq("family_id", familyId)
    .limit(MAX_VEHICLES);
  if (error) throw new Error("the family's vehicles could not be read");
  return (data ?? []) as GuardVehicleRow[];
}

/**
 * May a call of `domain`'s service with this payload (its data with
 * `entity_id` merged in) go to the family's Home Assistant? `load` and
 * `loadDevices` exist for the specs and the assistant's client; the entity
 * registry loader returns null when it cannot be read.
 */
export async function checkVehicleCommand(
  familyId: string,
  domain: string,
  payload: Record<string, unknown>,
  load: (familyId: string) => Promise<GuardVehicleRow[]> = loadFamilyVehicles,
  loadDevices: (familyId: string) => Promise<EntityDevices | null> = familyEntityDevices,
): Promise<VehicleCommandVerdict> {
  if (payloadHasControlCharacter(payload)) return { ok: false, reason: "invalid" };
  if (domain.trim().toLowerCase() === GROUP_DOMAIN) return { ok: false, reason: "group" };
  const reach = serviceCallReach(payload);
  if (!mayReachVehicleControl(reach)) return { ok: true };
  let vehicles: GuardVehicleRow[];
  try {
    vehicles = await load(familyId);
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  let refusing = vehicleRefusingCommand(reach, vehicles);
  // The car's own device: only asked about while a car has control off.
  if (!refusing && vehicles.some((row) => normaliseVehicleConfig(row?.config).allow_control !== true)) {
    let devices: EntityDevices | null = null;
    try {
      devices = await loadDevices(familyId);
    } catch {
      devices = null;
    }
    refusing = vehicleRefusingCommand(reach, vehicles, devices);
  }
  if (!refusing) return { ok: true };
  const nickname = typeof refusing.nickname === "string" && refusing.nickname.trim() ? refusing.nickname.trim() : null;
  return { ok: false, reason: "control_off", nickname };
}
