import { test, expect } from "@playwright/test";
import { runHomeAction, type HomeDeps } from "../src/lib/home/devices";
import { liveHomeDeps } from "../src/lib/home/live";
import { callHaService, type HaState } from "../src/lib/home/ha-client";
import { UnsafeServiceCall, VehicleControlOff, VehicleControlUnknown } from "../src/lib/home/errors";
import { checkVehicleCommand, type GuardVehicleRow } from "../src/lib/vehicles/control-guard";
import type { HomeAssistantSettings } from "../src/types/home-assistant";

/**
 * A car's `allow_control` binds the assistant too (owner decision,
 * 2026-12-07): while it is off, the Integration API runs no command on the
 * car's lock, climate, charge switch or any other commandable entity the
 * car's config names — the same refusal the screens' service route makes,
 * through the same function (`checkVehicleCommand`).
 *
 * Three layers, each against stubs that count what they were asked:
 * the shared check, the Home Assistant client every assistant action goes
 * through (`callHaService`, also the confirm path's), and the home action
 * flow, which refuses before anything is asked of a family member.
 */

const FAMILY = "11111111-1111-1111-1111-111111111111";
const CAR = { battery_level: "sensor.model_y_battery", climate_state: "climate.model_y_climate", locked: "lock.model_y_lock" };

function loader(rows: GuardVehicleRow[] | Error) {
  const asked: string[] = [];
  return {
    asked,
    load: async (familyId: string) => {
      asked.push(familyId);
      if (rows instanceof Error) throw rows;
      return rows;
    },
  };
}

test.describe("checkVehicleCommand", () => {
  test("a car's climate with control off is refused, naming the car", async () => {
    const { load, asked } = loader([{ nickname: "Model Y", config: CAR }]);
    expect(await checkVehicleCommand(FAMILY, "climate", { entity_id: "climate.model_y_climate" }, load)).toEqual({
      ok: false, reason: "control_off", nickname: "Model Y",
    });
    expect(asked).toEqual([FAMILY]);
  });

  test("with control on it may go", async () => {
    const { load } = loader([{ nickname: "Model Y", config: { ...CAR, allow_control: true } }]);
    expect(await checkVehicleCommand(FAMILY, "climate", { entity_id: "climate.model_y_climate" }, load)).toEqual({ ok: true });
  });

  test("a light never reads the cars", async () => {
    const { load, asked } = loader(new Error("must not be read"));
    expect(await checkVehicleCommand(FAMILY, "light", { entity_id: "light.kitchen", brightness_pct: 40 }, load)).toEqual({ ok: true });
    expect(asked).toEqual([]);
  });

  test("cars that cannot be read are not permission", async () => {
    const { load } = loader(new Error("db down"));
    expect(await checkVehicleCommand(FAMILY, "climate", { entity_id: "lock.model_y_lock" }, load)).toEqual({ ok: false, reason: "unavailable" });
  });

  test("a control character anywhere is refused without reading the cars", async () => {
    const { load, asked } = loader([{ nickname: "Model Y", config: CAR }]);
    for (const payload of [{ entity_id: "light.x", source: "Radio\u001f" }, { entity_id: "light.x", ["\u0085lock.model_y_lock"]: 1 }]) {
      expect(await checkVehicleCommand(FAMILY, "light", payload, load)).toEqual({ ok: false, reason: "invalid" });
    }
    expect(asked).toEqual([]);
  });

  test("the group domain is refused, and a group target while a car has control off", async () => {
    const { load } = loader([{ nickname: "Model Y", config: CAR }]);
    expect(await checkVehicleCommand(FAMILY, "group", { entity_id: "group.g" }, load)).toEqual({ ok: false, reason: "group" });
    expect(await checkVehicleCommand(FAMILY, "lock", { entity_id: "group.g" }, load)).toEqual({ ok: false, reason: "control_off", nickname: "Model Y" });
    const on = loader([{ nickname: "Model Y", config: { ...CAR, allow_control: true } }]);
    expect(await checkVehicleCommand(FAMILY, "lock", { entity_id: "group.g" }, on.load)).toEqual({ ok: true });
  });

  test("the same lowercasing and deep scan as the screens' route", async () => {
    const { load } = loader([{ nickname: "Model Y", config: CAR }]);
    expect((await checkVehicleCommand(FAMILY, "climate", { entity_id: "light.x", entities: { "LOCK.Model_Y_Lock": "unlocked" } }, load)).ok).toBe(false);
  });
});

const SETTINGS = { url: "http://ha.local:8123", access_token: "ha-secret-token" } as HomeAssistantSettings;

function stubIo(rows: GuardVehicleRow[] | Error) {
  const fetches: string[] = [];
  const cars = loader(rows);
  return {
    fetches,
    cars,
    io: {
      loadSettings: async () => SETTINGS,
      loadVehicles: cars.load,
      fetch: (async (input: string | URL | Request) => {
        fetches.push(String(input));
        return Response.json([]);
      }) as typeof fetch,
    },
  };
}

test.describe("callHaService, which every assistant action goes through", () => {
  test("climate.turn_on on the car's climate with control off throws before Home Assistant is asked", async () => {
    const { io, fetches } = stubIo([{ nickname: "Model Y", config: CAR }]);
    const err = await callHaService(FAMILY, "climate", "turn_on", "climate.model_y_climate", {}, io).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(VehicleControlOff);
    expect((err as VehicleControlOff).nickname).toBe("Model Y");
    expect(fetches).toEqual([]);
  });

  test("with control on it is sent", async () => {
    const { io, fetches } = stubIo([{ nickname: "Model Y", config: { ...CAR, allow_control: true } }]);
    expect(await callHaService(FAMILY, "climate", "turn_on", "climate.model_y_climate", {}, io)).toEqual({ ok: true, status: 200 });
    expect(fetches).toEqual(["http://ha.local:8123/api/services/climate/turn_on"]);
  });

  test("a control character in the data: nothing is sent, the cars are not read", async () => {
    const { io, fetches, cars } = stubIo([{ nickname: "Model Y", config: CAR }]);
    await expect(callHaService(FAMILY, "media_player", "select_source", "media_player.tv", { source: "\u001clock.model_y_lock" }, io)).rejects.toBeInstanceOf(UnsafeServiceCall);
    await expect(callHaService(FAMILY, "group", "set", "group.g", {}, io)).rejects.toBeInstanceOf(UnsafeServiceCall);
    expect(fetches).toEqual([]);
    expect(cars.asked).toEqual([]);
  });

  test("cars that cannot be read: nothing is sent", async () => {
    const { io, fetches } = stubIo(new Error("db down"));
    await expect(callHaService(FAMILY, "lock", "unlock", "lock.model_y_lock", {}, io)).rejects.toBeInstanceOf(VehicleControlUnknown);
    expect(fetches).toEqual([]);
  });

  test("a light is sent without reading the cars", async () => {
    const { io, fetches, cars } = stubIo(new Error("must not be read"));
    expect(await callHaService(FAMILY, "light", "turn_on", "light.kitchen", {}, io)).toEqual({ ok: true, status: 200 });
    expect(fetches).toHaveLength(1);
    expect(cars.asked).toEqual([]);
  });
});

test.describe("the assistant's home action", () => {
  const STATES: HaState[] = [
    { entity_id: "climate.model_y_climate", state: "off", attributes: {} },
    { entity_id: "lock.model_y_lock", state: "locked", attributes: {} },
    { entity_id: "light.kitchen", state: "off", attributes: {} },
  ];

  function deps(rows: GuardVehicleRow[] | Error) {
    const calls: string[] = [];
    const confirmations: string[] = [];
    const cars = loader(rows);
    const d: HomeDeps = {
      catalogueEntities: async () => [],
      catalogueEntity: async (_f, entityId) => ({ entityId, name: entityId, room: null }),
      getHaStates: async (_f, ids) => new Map(STATES.filter((s) => ids.includes(s.entity_id)).map((s) => [s.entity_id, s])),
      getHaState: async (_f, id) => STATES.find((s) => s.entity_id === id),
      callHaService: async (_f, domain, service, entityId) => {
        calls.push(`${domain}.${service} ${entityId}`);
        return { ok: true, status: 200 };
      },
      requestConfirmation: async (request) => {
        confirmations.push(request.entityId);
        return { requestId: "req-1", expiresAt: "2026-12-07T12:02:00.000Z" };
      },
      recordAction: async () => undefined,
      familyHasPin: async () => true,
      confirmationBudget: async () => ({ ok: true }),
      checkVehicleCommand: (familyId, domain, payload) => checkVehicleCommand(familyId, domain, payload, cars.load),
    };
    return { d, calls, confirmations, cars };
  }

  const act = (entity: string, body: unknown, d: HomeDeps) =>
    runHomeAction({ familyId: FAMILY, tokenId: "tok-1", tokenName: "Claude", rawEntity: entity, body }, d);

  test("climate.turn_on on the car with control off is refused, with a reason the assistant can relay", async () => {
    const { d, calls } = deps([{ nickname: "Model Y", config: CAR }]);
    const res = await act("climate.model_y_climate", { service: "turn_on" }, d);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("forbidden");
    expect(res.body.reason).toBe("vehicle_control_off");
    expect(String(res.body.error)).toContain("Control from screens and the assistant is off for Model Y");
    expect(calls).toEqual([]);
  });

  test("an unlock is refused before any family member is asked", async () => {
    const { d, calls, confirmations } = deps([{ nickname: "Model Y", config: CAR }]);
    const res = await act("lock.model_y_lock", { service: "unlock" }, d);
    expect(res.status).toBe(403);
    expect(confirmations).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("with control on, the existing policy decides: climate.turn_on runs", async () => {
    const { d, calls } = deps([{ nickname: "Model Y", config: { ...CAR, allow_control: true } }]);
    const res = await act("climate.model_y_climate", { service: "turn_on" }, d);
    expect(res.status).toBe(200);
    expect(calls).toEqual(["climate.turn_on climate.model_y_climate"]);
  });

  test("a light is unaffected, and never reads the cars", async () => {
    const { d, calls, cars } = deps(new Error("must not be read"));
    const res = await act("light.kitchen", { service: "turn_on" }, d);
    expect(res.status).toBe(200);
    expect(calls).toEqual(["light.turn_on light.kitchen"]);
    expect(cars.asked).toEqual([]);
  });

  test("cars that cannot be read: refused as unavailable, nothing run", async () => {
    const { d, calls } = deps(new Error("db down"));
    const res = await act("climate.model_y_climate", { service: "turn_on" }, d);
    expect(res.status).toBe(503);
    expect(calls).toEqual([]);
  });

  // The policy already refuses one in a text field (policy.ts `text`); this pins the answer whichever layer gives it.
  test("a control character in the data is an invalid request, nothing run", async () => {
    const { d, calls, cars } = deps([{ nickname: "Model Y", config: CAR }]);
    const res = await act("media_player.tv", { service: "select_source", data: { source: "Radio\u001f" } }, d);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("invalid_request");
    expect(calls).toEqual([]);
    expect(cars.asked).toEqual([]);
  });

  test("a refusal from the client itself (no early check) is the same answer", async () => {
    const { d } = deps([]);
    delete d.checkVehicleCommand;
    d.callHaService = async () => {
      throw new VehicleControlOff("Model Y");
    };
    const res = await act("climate.model_y_climate", { service: "turn_on" }, d);
    expect(res.status).toBe(403);
    expect(res.body.reason).toBe("vehicle_control_off");
  });

  test("the live wiring checks the cars", () => {
    expect(liveHomeDeps.checkVehicleCommand).toBeDefined();
  });
});
