import { test, expect } from "@playwright/test";
import { NextRequest } from "next/server";
import { POST as servicesPost } from "../src/app/api/homeassistant/services/route";
import { STUB_DB_ORIGIN, STUB_FAMILY, routeDbAnswer, rows, stubCookie, installRouteDbStub } from "./helpers/route-db-stub";

/**
 * A car's lock, climate and charge switch take commands from a screen only
 * while the household has switched control on for that car (owner decision,
 * 2026-12-07). Hiding the buttons is not enough: the service route itself
 * refuses, before anything reaches Home Assistant, a command to one of those
 * entities while the car's `allow_control` is not `true`.
 *
 * The route runs in process against a stand-in database (one signed-in
 * screen, one Home Assistant, the `vehicles` rows below) and a stand-in Home
 * Assistant that counts what it is asked to do.
 */

installRouteDbStub();

const HA = "http://ha.vehicle-guard.invalid";
const OTHER_FAMILY = "c1a0de00-5e55-4000-8000-0000000fb002";
const realFetch = globalThis.fetch;

let upstream: string[] = [];
let vehicleQueries: URL[] = [];
let vehicles: Array<{ family_id: string; config: unknown }> = [];
let vehiclesFail = false;

const CAR = {
  battery_level: "sensor.model_y_battery",
  locked: "lock.model_y_lock",
  climate_state: "climate.model_y_climate",
  charge_switch_entity: "switch.model_y_charger",
  trunk: "cover.model_y_trunk",
  charge_limit: "number.model_y_charge_limit",
};

test.beforeEach(() => {
  upstream = [];
  vehicleQueries = [];
  vehicles = [];
  vehiclesFail = false;
  rows.settings.push({ family_id: STUB_FAMILY, key: "home_assistant", value: { url: HA, access_token: "long-lived-token" } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = String(input instanceof Request ? input.url : input);
    const url = new URL(href);
    if (url.origin === STUB_DB_ORIGIN && url.pathname.endsWith("/vehicles")) {
      vehicleQueries.push(url);
      if (vehiclesFail) return new Response(JSON.stringify({ message: "boom" }), { status: 500 });
      const family = url.searchParams.get("family_id");
      const found = vehicles.filter((v) => !family || family === `eq.${v.family_id}`).map((v) => ({ config: v.config }));
      return new Response(JSON.stringify(found), { status: 200, headers: { "content-type": "application/json" } });
    }
    const db = routeDbAnswer(input, init);
    if (db) return db;
    upstream.push(href);
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});

test.afterEach(() => {
  globalThis.fetch = realFetch;
});

function serviceCall(body: Record<string, unknown>): Promise<Response> {
  return servicesPost(
    new NextRequest("http://localhost/api/homeassistant/services", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: stubCookie },
      body: JSON.stringify({ family_id: STUB_FAMILY, ...body }),
    }),
  );
}

async function expectRefused(res: Response) {
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: "VEHICLE_CONTROL_OFF" });
  expect(upstream).toEqual([]);
}

test.describe("a car with control off", () => {
  test.beforeEach(() => {
    vehicles.push({ family_id: STUB_FAMILY, config: { ...CAR } });
  });

  test("unlocking its lock is refused before Home Assistant hears of it", async () => {
    await expectRefused(await serviceCall({ domain: "lock", service: "unlock", entity_id: "lock.model_y_lock" }));
    expect(vehicleQueries.length).toBeGreaterThan(0);
  });

  test("its climate and its charge switch are refused too", async () => {
    await expectRefused(await serviceCall({ domain: "climate", service: "turn_on", entity_id: "climate.model_y_climate" }));
    await expectRefused(await serviceCall({ domain: "switch", service: "turn_on", entity_id: "switch.model_y_charger" }));
    await expectRefused(await serviceCall({ domain: "homeassistant", service: "turn_on", entity_id: "switch.model_y_charger" }));
  });

  test("a list mixing a light and the car's lock is refused", async () => {
    await expectRefused(
      await serviceCall({ domain: "homeassistant", service: "turn_off", entity_id: ["light.kitchen", "lock.model_y_lock"] }),
    );
  });

  test("the lock named in service_data or its target is refused", async () => {
    await expectRefused(await serviceCall({ domain: "lock", service: "unlock", service_data: { entity_id: "lock.model_y_lock" } }));
    await expectRefused(
      await serviceCall({ domain: "lock", service: "unlock", service_data: { target: { entity_id: ["lock.model_y_lock"] } } }),
    );
  });

  test("a call aimed at an area, a device or every entity is refused", async () => {
    await expectRefused(await serviceCall({ domain: "lock", service: "unlock", service_data: { entity_id: "all" } }));
    await expectRefused(await serviceCall({ domain: "lock", service: "unlock", service_data: { area_id: "garage" } }));
    await expectRefused(await serviceCall({ domain: "lock", service: "unlock", service_data: { target: { device_id: "abc" } } }));
  });

  test("Home Assistant lowercases entity ids, so an upper-case one is no way round", async () => {
    // Not an entity id by Home Assistant's pattern: refused as malformed before anything else.
    for (const entity_id of ["LOCK.MODEL_Y_LOCK", "lock.MODEL_Y_LOCK", " lock.model_y_lock"]) {
      const res = await serviceCall({ domain: "lock", service: "unlock", service_data: { entity_id } });
      expect(res.status, entity_id).toBe(400);
      const target = await serviceCall({ domain: "lock", service: "unlock", service_data: { target: { entity_id: [entity_id] } } });
      expect(target.status, entity_id).toBe(400);
      const top = await serviceCall({ domain: "lock", service: "unlock", entity_id });
      expect(top.status, entity_id).toBe(400);
    }
    expect(upstream).toEqual([]);
  });

  // scene.apply and scene.create never get this far: no screen sends them, so
  // the route refuses them first (ha-services-allowlist.spec.ts). The scan is
  // still held to finding the car under any key of a call that is allowed.
  test("entity ids under any other key are found too", async () => {
    await expectRefused(
      await serviceCall({ domain: "scene", service: "turn_on", service_data: { entities: { "lock.model_y_lock": "unlocked" } } }),
    );
    await expectRefused(
      await serviceCall({
        domain: "script",
        service: "turn_on",
        service_data: { scene_id: "x", entities: { "LOCK.Model_Y_Lock": { state: "unlocked" } } },
      }),
    );
    await expectRefused(
      await serviceCall({ domain: "scene", service: "turn_on", service_data: { scene_id: "y", snapshot_entities: ["switch.model_y_charger"] } }),
    );
    await expectRefused(
      await serviceCall({ domain: "script", service: "turn_on", service_data: { variables: { target: { entity_id: "climate.model_y_climate" } } } }),
    );
    await expectRefused(
      await serviceCall({ domain: "script", service: "turn_on", service_data: { variables: { which: "light.x, Lock.Model_Y_Lock" } } }),
    );
  });

  test("a control character anywhere in the call is refused before anything is read or sent", async () => {
    const bodies: Record<string, unknown>[] = [
      { domain: "light", service: "turn_on", service_data: { object_id: "g", entities: "\u001clock.model_y_lock" } },
      { domain: "lock", service: "unlock", service_data: { entities: "lock.model_y_lock\u001f" } },
      { domain: "scene", service: "turn_on", service_data: { entities: { "\u0085lock.model_y_lock": "unlocked" } } },
      { domain: "script", service: "turn_on", service_data: { variables: { which: "light.x,\u001flock.model_y_lock" } } },
      { domain: "light", service: "turn_on", entity_id: "light.x", service_data: { effect: "Rainbow\u0000" } },
    ];
    for (const body of bodies) {
      const res = await serviceCall(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(upstream).toEqual([]);
    expect(vehicleQueries).toEqual([]);
  });

  test("the group domain is refused whole: a group could be made to hold the car", async () => {
    // No screen sends a group service: the allowlist refuses it before the car
    // guard's own refusal of the domain (which the assistant's path relies on).
    const res = await serviceCall({ domain: "group", service: "set", service_data: { object_id: "g", entities: "lock.model_y_lock" } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "SERVICE_NOT_ALLOWED" });
    expect(upstream).toEqual([]);
    expect((await serviceCall({ domain: "group", service: "reload" })).status).toBe(403);
    expect(upstream).toEqual([]);
    expect(vehicleQueries).toEqual([]);
  });

  test("a command to a group is refused while a car has control off: its members cannot be seen", async () => {
    await expectRefused(await serviceCall({ domain: "lock", service: "unlock", entity_id: "group.garage" }));
    await expectRefused(await serviceCall({ domain: "homeassistant", service: "turn_on", entity_id: ["light.x", "group.garage"] }));
  });

  test("the trunk and the charge limit are the car's too", async () => {
    await expectRefused(await serviceCall({ domain: "cover", service: "open_cover", entity_id: "cover.model_y_trunk" }));
    await expectRefused(
      await serviceCall({ domain: "number", service: "set_value", entity_id: "number.model_y_charge_limit", service_data: { value: 100 } }),
    );
  });

  test("a light is unaffected", async () => {
    const res = await serviceCall({ domain: "light", service: "turn_on", entity_id: "light.x" });
    expect(res.status).toBe(200);
    expect(upstream).toEqual([`${HA}/api/services/light/turn_on`]);
  });
});

test("with control on, the unlock is forwarded", async () => {
  vehicles.push({ family_id: STUB_FAMILY, config: { ...CAR, allow_control: true } });
  const res = await serviceCall({ domain: "lock", service: "unlock", entity_id: "lock.model_y_lock" });
  expect(res.status).toBe(200);
  expect(upstream).toEqual([`${HA}/api/services/lock/unlock`]);
});

test("with every car's control on, a command to a group is forwarded", async () => {
  vehicles.push({ family_id: STUB_FAMILY, config: { ...CAR, allow_control: true } });
  const res = await serviceCall({ domain: "lock", service: "unlock", entity_id: "group.garage" });
  expect(res.status).toBe(200);
  expect(upstream).toEqual([`${HA}/api/services/lock/unlock`]);
});

test("the group domain stays refused with control on", async () => {
  vehicles.push({ family_id: STUB_FAMILY, config: { ...CAR, allow_control: true } });
  const res = await serviceCall({ domain: "group", service: "set", service_data: { object_id: "g", entities: "light.x" } });
  expect(res.status).toBe(403);
  expect(upstream).toEqual([]);
});

test("a car configured with capitals is matched as Home Assistant reads it", async () => {
  vehicles.push({ family_id: STUB_FAMILY, config: { locked: "lock.Model_Y_Lock" } });
  await expectRefused(await serviceCall({ domain: "lock", service: "unlock", entity_id: "lock.model_y_lock" }));
});

test("service_data may still say all or none", async () => {
  const none = await serviceCall({ domain: "lock", service: "unlock", service_data: { entity_id: "none" } });
  expect(none.status).toBe(200);
  const bad = await serviceCall({ domain: "light", service: "turn_on", service_data: { entity_id: "../x" } });
  expect(bad.status).toBe(400);
  expect(upstream).toEqual([`${HA}/api/services/lock/unlock`]);
});

test("a sensor in the lock slot does not make the lock a car's control", async () => {
  vehicles.push({ family_id: STUB_FAMILY, config: { locked: "binary_sensor.model_y_lock" } });
  const res = await serviceCall({ domain: "lock", service: "unlock", entity_id: "lock.front_door" });
  expect(res.status).toBe(200);
  expect(upstream).toHaveLength(1);
});

test("another family's car is never consulted", async () => {
  // The same lock in another family, control off: only this family's cars count.
  vehicles.push({ family_id: STUB_FAMILY, config: { ...CAR, allow_control: true } });
  vehicles.push({ family_id: OTHER_FAMILY, config: { ...CAR } });
  const res = await serviceCall({ domain: "lock", service: "unlock", entity_id: "lock.model_y_lock" });
  expect(res.status).toBe(200);
  expect(upstream).toEqual([`${HA}/api/services/lock/unlock`]);
  expect(vehicleQueries.length).toBeGreaterThan(0);
  for (const q of vehicleQueries) expect(q.searchParams.get("family_id")).toBe(`eq.${STUB_FAMILY}`);
});

test("a body naming another family is refused before the cars are read", async () => {
  vehicles.push({ family_id: OTHER_FAMILY, config: { ...CAR, allow_control: true } });
  const res = await serviceCall({ family_id: OTHER_FAMILY, domain: "lock", service: "unlock", entity_id: "lock.model_y_lock" });
  expect(res.status).toBe(401);
  expect(upstream).toEqual([]);
  expect(vehicleQueries).toEqual([]);
});

test("when the cars cannot be read, a command to a lock does not go", async () => {
  vehiclesFail = true;
  const res = await serviceCall({ domain: "lock", service: "unlock", entity_id: "lock.model_y_lock" });
  expect(res.status).toBe(503);
  expect(upstream).toEqual([]);
});

test("a light never waits on the cars", async () => {
  vehiclesFail = true;
  const res = await serviceCall({ domain: "light", service: "turn_on", entity_id: ["light.a", "light.b"] });
  expect(res.status).toBe(200);
  expect(vehicleQueries).toEqual([]);
});
