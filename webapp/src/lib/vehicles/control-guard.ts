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
 */

import { createAdminClient } from "@/lib/db/server";
import { mayReachVehicleControl, payloadHasControlCharacter, serviceCallReach, vehicleRefusingCommand } from "@/plugins/vehicles/config";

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
 * `entity_id` merged in) go to the family's Home Assistant? `load` exists
 * for the specs.
 */
export async function checkVehicleCommand(
  familyId: string,
  domain: string,
  payload: Record<string, unknown>,
  load: (familyId: string) => Promise<GuardVehicleRow[]> = loadFamilyVehicles,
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
  const refusing = vehicleRefusingCommand(reach, vehicles);
  if (!refusing) return { ok: true };
  const nickname = typeof refusing.nickname === "string" && refusing.nickname.trim() ? refusing.nickname.trim() : null;
  return { ok: false, reason: "control_off", nickname };
}
