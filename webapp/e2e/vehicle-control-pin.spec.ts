import { test, expect } from "@playwright/test";
import { NextRequest } from "next/server";
import { PATCH as vehiclePatch, DELETE as vehicleDelete } from "../src/app/api/vehicles/[id]/route";
import { POST as vehiclesPost } from "../src/app/api/vehicles/route";
import { SESSION_ROW, STUB_DB_ORIGIN, STUB_FAMILY, routeDbAnswer, rows, stubCookie, installRouteDbStub } from "./helpers/route-db-stub";

/**
 * Switching a car's control from the screens on (or off) is a parent's
 * setting: it decides whether any screen of the family can unlock the car. So
 * it needs the settings PIN, as /api/settings does — not merely a session.
 * Every other change to a car (its name, its entities) stays as it was.
 *
 * The routes run in process against a stand-in database: one signed-in
 * screen, a PIN set for the family, and the `vehicles` rows below, whose
 * writes are recorded.
 */

installRouteDbStub();

const CAR_ID = "c1a0de00-5e55-4000-8000-0000000ca001";
const realFetch = globalThis.fetch;

type Row = { id: string; family_id: string; nickname: string; vendor?: string; config: Record<string, unknown>; position: number };
let vehicles: Row[] = [];
let writes: Array<{ method: string; body: Record<string, unknown> }> = [];

const eq = (url: URL, column: string) => url.searchParams.get(column)?.replace(/^eq\./, "");

test.beforeEach(() => {
  vehicles = [
    { id: CAR_ID, family_id: STUB_FAMILY, nickname: "Model Y", vendor: "tesla", config: { locked: "lock.model_y_lock" }, position: 0 },
  ];
  writes = [];
  rows.integration_secrets.push({ family_id: STUB_FAMILY, key: "settings_pin", value: { pin: "1234" } });
  SESSION_ROW.settings_unlocked_until = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.origin === STUB_DB_ORIGIN && url.pathname.endsWith("/vehicles")) {
      const method = (init?.method ?? "GET").toUpperCase();
      const matching = vehicles.filter(
        (v) => (!eq(url, "id") || v.id === eq(url, "id")) && (!eq(url, "family_id") || v.family_id === eq(url, "family_id")),
      );
      let answer: unknown[] = matching;
      if (method === "DELETE") {
        writes.push({ method, body: {} });
        vehicles = vehicles.filter((v) => !matching.includes(v));
        return new Response(null, { status: 204 });
      }
      if (method === "PATCH" || method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const one = Array.isArray(body) ? body[0] : body;
        writes.push({ method, body: one });
        if (method === "PATCH") for (const v of matching) Object.assign(v, one);
        else vehicles.push({ id: "new", ...one });
        answer = method === "PATCH" ? matching : [vehicles[vehicles.length - 1]];
      }
      const single = (init?.headers as Record<string, string> | undefined)?.Accept?.includes("vnd.pgrst.object");
      return new Response(JSON.stringify(single ? answer[0] ?? null : answer), {
        status: method === "POST" ? 201 : 200,
        headers: { "content-type": "application/json" },
      });
    }
    return routeDbAnswer(input, init) ?? new Response("{}", { status: 404 });
  }) as typeof fetch;
});

test.afterEach(() => {
  globalThis.fetch = realFetch;
  SESSION_ROW.settings_unlocked_until = null;
});

const unlock = () => {
  SESSION_ROW.settings_unlocked_until = new Date(Date.now() + 10 * 60_000).toISOString();
};

function patch(body: Record<string, unknown>): Promise<Response> {
  return vehiclePatch(
    new NextRequest(`http://localhost/api/vehicles/${CAR_ID}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: stubCookie },
      body: JSON.stringify({ family_id: STUB_FAMILY, ...body }),
    }),
    { params: Promise.resolve({ id: CAR_ID }) },
  );
}

function remove(): Promise<Response> {
  return vehicleDelete(
    new NextRequest(`http://localhost/api/vehicles/${CAR_ID}?family_id=${STUB_FAMILY}`, {
      method: "DELETE",
      headers: { cookie: stubCookie },
    }),
    { params: Promise.resolve({ id: CAR_ID }) },
  );
}

function create(body: Record<string, unknown>): Promise<Response> {
  return vehiclesPost(
    new NextRequest("http://localhost/api/vehicles", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: stubCookie },
      body: JSON.stringify({ family_id: STUB_FAMILY, vendor: "tesla", nickname: "New", ...body }),
    }),
  );
}

test("turning control on without the PIN is refused, and nothing is stored", async () => {
  const res = await patch({ config: { locked: "lock.model_y_lock", allow_control: true } });
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: "pin_required" });
  expect(writes).toEqual([]);
  expect(vehicles[0].config.allow_control).toBeUndefined();
});

test("turning control off again needs the PIN too", async () => {
  vehicles[0].config = { locked: "lock.model_y_lock", allow_control: true };
  const res = await patch({ config: { locked: "lock.model_y_lock", allow_control: false } });
  expect(res.status).toBe(403);
  expect(writes).toEqual([]);
});

test("with settings unlocked, it is saved", async () => {
  unlock();
  const res = await patch({ config: { locked: "lock.model_y_lock", allow_control: true } });
  expect(res.status).toBe(200);
  expect(writes).toHaveLength(1);
  expect(vehicles[0].config.allow_control).toBe(true);
});

test.describe("what the server guards cannot be taken away without the PIN", () => {
  test("removing the car's lock is refused, and nothing is stored", async () => {
    const res = await patch({ config: { battery_level: "sensor.b" } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "pin_required" });
    expect(writes).toEqual([]);
    expect(vehicles[0].config).toEqual({ locked: "lock.model_y_lock" });
  });

  test("repointing the lock at another lock is refused", async () => {
    const res = await patch({ config: { locked: "lock.front_door" } });
    expect(res.status).toBe(403);
    expect(vehicles[0].config.locked).toBe("lock.model_y_lock");
  });

  test("adding a trunk cover is a change to the guarded set too", async () => {
    const res = await patch({ config: { locked: "lock.model_y_lock", trunk: "cover.model_y_trunk" } });
    expect(res.status).toBe(403);
  });

  test("a temperature changes freely, and the lock's spelling does not count as a change", async () => {
    expect((await patch({ config: { locked: "lock.model_y_lock", inside_temperature: "sensor.c" } })).status).toBe(200);
    expect((await patch({ config: { locked: " Lock.Model_Y_Lock", inside_temperature: "sensor.c" } })).status).toBe(200);
  });

  test("deleting a car with a guarded entity is refused, and the car stays", async () => {
    const res = await remove();
    expect(res.status).toBe(403);
    expect(vehicles.map((v) => v.id)).toEqual([CAR_ID]);
    expect(writes).toEqual([]);
  });

  test("with settings unlocked, each goes through", async () => {
    unlock();
    expect((await patch({ config: { locked: "lock.front_door" } })).status).toBe(200);
    expect(vehicles[0].config).toEqual({ locked: "lock.front_door" });
    expect((await patch({ config: { battery_level: "sensor.b" } })).status).toBe(200);
    expect(vehicles[0].config).toEqual({ battery_level: "sensor.b" });
    vehicles[0].config = { locked: "lock.model_y_lock" };
    expect((await remove()).status).toBe(200);
    expect(vehicles).toEqual([]);
  });

  test("a car whose entities say which device is the car takes that guard with it: deleting it needs the PIN", async () => {
    vehicles[0].config = { battery_level: "sensor.b", doors: "binary_sensor.d" };
    expect((await remove()).status).toBe(403);
    expect(vehicles.map((v) => v.id)).toEqual([CAR_ID]);
  });

  test("a car with nothing that guards is deleted without the PIN", async () => {
    vehicles[0].config = { inside_temperature: "sensor.garage", location: "device_tracker.pixel" };
    expect((await remove()).status).toBe(200);
    expect(vehicles).toEqual([]);
  });
});

test.describe("the car's kind is a parent's setting too", () => {
  test("changing the vendor without the PIN is refused, and nothing is stored", async () => {
    const res = await patch({ vendor: "generic-ev" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "pin_required" });
    expect(writes).toEqual([]);
    expect(vehicles[0].vendor).toBe("tesla");
  });

  test("with settings unlocked, the vendor changes", async () => {
    unlock();
    expect((await patch({ vendor: "generic-ev" })).status).toBe(200);
    expect(vehicles[0].vendor).toBe("generic-ev");
  });

  test("the same vendor sent again needs no PIN", async () => {
    expect((await patch({ vendor: "tesla", nickname: "Blitz" })).status).toBe(200);
  });

  test("an unknown vendor is refused as malformed, PIN or not", async () => {
    unlock();
    for (const vendor of ["bmw", "", "TESLA", 5, null]) {
      const res = await patch({ vendor });
      expect(res.status, String(vendor)).toBe(400);
    }
    expect(writes).toEqual([]);
  });
});

test.describe("the entities that say which device is the car need the PIN", () => {
  // A generic car whose only link to its device is the battery sensor: the
  // horn and the doors on that device are guarded through it.
  test.beforeEach(() => {
    vehicles[0].vendor = "generic-ev";
    vehicles[0].config = { battery_level: "sensor.model_y_battery" };
  });

  for (const [what, config] of [
    ["repointing the battery", { battery_level: "sensor.other_battery" }],
    ["removing the battery", {}],
    ["adding a doors reading", { battery_level: "sensor.model_y_battery", doors: "binary_sensor.model_y_doors" }],
    ["changing the odometer", { battery_level: "sensor.model_y_battery", odometer: "sensor.x_odometer" }],
    ["repointing the battery in other capitals", { battery_level: "SENSOR.Other_Battery" }],
  ] as const) {
    test(`${what} without the PIN is refused, and nothing is stored`, async () => {
      const res = await patch({ config });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "pin_required" });
      expect(writes).toEqual([]);
      expect(vehicles[0].config).toEqual({ battery_level: "sensor.model_y_battery" });
    });
  }

  test("the same entity in other capitals is no change", async () => {
    expect((await patch({ config: { battery_level: "SENSOR.Model_Y_Battery" } })).status).toBe(200);
  });

  test("with settings unlocked, it is saved", async () => {
    unlock();
    expect((await patch({ config: { battery_level: "sensor.other_battery" } })).status).toBe(200);
    expect(vehicles[0].config.battery_level).toBe("sensor.other_battery");
  });
});

test("a nickname, a display setting or a reading that says nothing about the device changes without the PIN", async () => {
  const base = { locked: "lock.model_y_lock" };
  expect((await patch({ nickname: "Blitz" })).status).toBe(200);
  expect(vehicles[0].nickname).toBe("Blitz");
  for (const extra of [
    { tire_pressure_unit: "psi" },
    { cost_per_kwh: 0.3, currency: "EUR" },
    { show_on_screensaver: true },
    { inside_temperature: "sensor.garage_temperature" },
    { outside_temperature: "sensor.weather_temperature" },
    { location: "device_tracker.pixel" },
  ]) {
    const res = await patch({ config: { ...base, ...extra } });
    expect(res.status, JSON.stringify(extra)).toBe(200);
  }
  expect(writes).toHaveLength(7);
});

test("a config saved with control left as it is passes without the PIN", async () => {
  vehicles[0].config = { locked: "lock.model_y_lock", allow_control: true };
  const res = await patch({ config: { locked: "lock.model_y_lock", cost_per_kwh: 0.3, allow_control: true } });
  expect(res.status).toBe(200);
});

test("a new car cannot be created with control on without the PIN", async () => {
  const res = await create({ config: { locked: "lock.x", allow_control: true } });
  expect(res.status).toBe(403);
  expect(writes).toEqual([]);
  expect((await create({ config: { locked: "lock.x" } })).status).toBe(201);
  unlock();
  expect((await create({ config: { locked: "lock.y", allow_control: true } })).status).toBe(201);
  expect(writes).toHaveLength(2);
});
