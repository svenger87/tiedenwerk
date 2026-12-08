import { test, expect } from "@playwright/test";
import {
  normaliseVehicleConfig,
  isVehicleConfigured,
  vehicleControls,
  vehicleControlEntityIds,
  serviceCallReach,
  payloadHasControlCharacter,
  mayReachVehicleControl,
  vehicleCommandRefused,
} from "../src/plugins/vehicles/config";
import { pluggedInOf, readVehicle, vehicleZone } from "../src/plugins/vehicles/readings";
import { chargeEtaClock } from "../src/plugins/vehicles/charge-eta";
import { collectUsedEntityIds } from "../src/lib/ha/used-entities";

/**
 * One config model for every car (plugins/vehicles/config.ts), and the small
 * readings the card is built from: which entities a car may be controlled
 * through, where it is, whether it is plugged in, and when it will be full.
 */

const ENTITIES = {
  battery_level: "sensor.model_y_battery",
  battery_range: "sensor.model_y_range",
  charging_state: "sensor.model_y_charging",
  locked: "lock.model_y_lock",
  climate_state: "climate.model_y_climate",
  location: "device_tracker.model_y_location",
};

test.describe("normaliseVehicleConfig", () => {
  test("a Tesla-shaped and a generic-shaped config with the same entities normalise equal", () => {
    const tesla = normaliseVehicleConfig({ ...ENTITIES, show_on_dashboard: true, cost_per_kwh: 0.3 });
    const { battery_range, ...rest } = ENTITIES;
    const generic = normaliseVehicleConfig({ ...rest, range: battery_range, show_on_dashboard: true, cost_per_kwh: 0.3 });
    expect({ ...generic, range: undefined }).toEqual({ ...tesla, range: undefined });
    expect(generic.battery_range).toBe("sensor.model_y_range");
  });

  test("the legacy range key is read as battery_range", () => {
    expect(normaliseVehicleConfig({ range: "sensor.r" }).battery_range).toBe("sensor.r");
    expect(normaliseVehicleConfig({ range: "sensor.r", battery_range: "sensor.b" }).battery_range).toBe("sensor.b");
  });

  test("anything that is not an object is an empty config", () => {
    for (const raw of [null, undefined, "x", 3, ["a"]]) expect(normaliseVehicleConfig(raw)).toEqual({});
  });

  test("a car is configured once it names a battery", () => {
    expect(isVehicleConfigured({})).toBe(false);
    expect(isVehicleConfigured({ battery_level: "sensor.b" })).toBe(true);
  });
});

test.describe("vehicleControls", () => {
  const CONTROLS = {
    locked: "lock.model_y_lock",
    climate_state: "climate.model_y_climate",
    charge_switch_entity: "switch.model_y_charger",
  };

  test("nothing is controllable unless control is switched on", () => {
    expect(vehicleControls(CONTROLS)).toEqual([]);
    expect(vehicleControls({ ...CONTROLS, allow_control: false })).toEqual([]);
  });

  test("with control on, the lock, the climate and the charge switch", () => {
    expect(vehicleControls({ ...CONTROLS, allow_control: true })).toEqual([
      { slot: "lock", entityId: "lock.model_y_lock", control: "lock" },
      { slot: "climate", entityId: "climate.model_y_climate", control: "power" },
      { slot: "charge", entityId: "switch.model_y_charger", control: "toggle" },
    ]);
  });

  test("an input_boolean can be the charge switch", () => {
    expect(vehicleControls({ charge_switch_entity: "input_boolean.charge", allow_control: true })).toEqual([
      { slot: "charge", entityId: "input_boolean.charge", control: "toggle" },
    ]);
  });

  test("a sensor or binary_sensor in a control slot stays read-only", () => {
    expect(
      vehicleControls({
        locked: "binary_sensor.model_y_lock",
        climate_state: "sensor.model_y_hvac",
        charge_switch_entity: "binary_sensor.model_y_charger",
        allow_control: true,
      }),
    ).toEqual([]);
  });

  test("the server's map: every control entity of every car, off unless that car allows it", () => {
    const map = vehicleControlEntityIds([
      { config: { ...CONTROLS } },
      { config: { locked: "lock.other_car", allow_control: true } },
      { config: { locked: "binary_sensor.read_only", allow_control: false } },
      { config: null },
    ]);
    expect(Object.fromEntries(map)).toEqual({
      "lock.model_y_lock": false,
      "climate.model_y_climate": false,
      "switch.model_y_charger": false,
      "lock.other_car": true,
    });
  });

  test("the server's map also holds every other commandable entity the car names", () => {
    const map = vehicleControlEntityIds([
      {
        config: {
          trunk: "cover.model_y_trunk",
          frunk: "cover.model_y_frunk",
          charge_limit: "number.model_y_charge_limit",
          state: "select.model_y_mode",
          doors: "binary_sensor.model_y_doors",
          battery_level: "sensor.model_y_battery",
          windows: "button.model_y_vent",
        },
      },
    ]);
    expect(Object.fromEntries(map)).toEqual({
      "cover.model_y_trunk": false,
      "cover.model_y_frunk": false,
      "number.model_y_charge_limit": false,
      "select.model_y_mode": false,
      "button.model_y_vent": false,
    });
    // The card's controls stay the three slots.
    expect(vehicleControls({ trunk: "cover.model_y_trunk", charge_limit: "number.x", allow_control: true })).toEqual([]);
  });

  test("the server's map is keyed as Home Assistant reads ids: lower case, trimmed", () => {
    const map = vehicleControlEntityIds([{ config: { locked: " Lock.Model_Y_Lock " } }]);
    expect(Object.fromEntries(map)).toEqual({ "lock.model_y_lock": false });
  });

  test("an entity two cars share is off when either car has control off", () => {
    const map = vehicleControlEntityIds([
      { config: { locked: "lock.shared", allow_control: true } },
      { config: { locked: "lock.shared", allow_control: false } },
    ]);
    expect(map.get("lock.shared")).toBe(false);
  });
});

test.describe("what a service call reaches", () => {
  const map = vehicleControlEntityIds([{ config: { locked: "lock.model_y_lock" } }]);
  const refused = (payload: Record<string, unknown>) => {
    const reach = serviceCallReach(payload);
    return mayReachVehicleControl(reach) && vehicleCommandRefused(reach, map);
  };

  test("upper case either way is the same entity", () => {
    expect(refused({ entity_id: "LOCK.MODEL_Y_LOCK" })).toBe(true);
    expect(refused({ entity_id: "lock.MODEL_Y_LOCK" })).toBe(true);
    expect(refused({ entity_id: " lock.model_y_lock " })).toBe(true);
  });

  test("keys and values anywhere in the payload, comma lists split", () => {
    expect(refused({ entities: { "lock.model_y_lock": "unlocked" } })).toBe(true);
    expect(refused({ a: [{ b: { c: "light.x,lock.model_y_lock" } }] })).toBe(true);
    expect(refused({ entity_id: "light.x", brightness: 3 })).toBe(false);
  });

  test("Python's whitespace is stripped as Home Assistant strips it", () => {
    for (const pad of ["\u001c", "\u001d", "\u001e", "\u001f", "\u0085", "\u00a0", "\u3000"]) {
      expect(serviceCallReach({ entities: `${pad}lock.model_y_lock` }).ids, JSON.stringify(pad)).toContain("lock.model_y_lock");
      expect(serviceCallReach({ entities: `lock.model_y_lock${pad}` }).ids, JSON.stringify(pad)).toContain("lock.model_y_lock");
      expect(serviceCallReach({ a: `light.x,${pad}lock.model_y_lock` }).ids, JSON.stringify(pad)).toContain("lock.model_y_lock");
      expect(serviceCallReach({ [`${pad}lock.model_y_lock`]: "unlocked" }).ids, JSON.stringify(pad)).toContain("lock.model_y_lock");
    }
    expect(refused({ add_entities: ["\u001clock.model_y_lock"] })).toBe(true);
  });

  test("a long run of whitespace inside an id is stripped in linear time", () => {
    // A regex ending in `[\s…]+$` retries the run from every start: 40 000 tabs
    // and a letter took seconds that way (CodeQL js/polynomial-redos).
    const run = "\t".repeat(40_000);
    const started = performance.now();
    const values = (entityId: string) => serviceCallReach({ entity_id: entityId }).ids.filter((id) => id !== "entity_id");
    expect(values(`${run}x`)).toEqual(["x"]);
    expect(values(`x${run}`)).toEqual(["x"]);
    expect(values(`x${run}y`)).toEqual([`x${run}y`]);
    expect(values(run)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(250);
  });

  test("a control character anywhere, in a value or a key, is found", () => {
    for (const ch of ["\u0000", "\u001c", "\u001f", "\u007f", "\u0085", "\u009f"]) {
      expect(payloadHasControlCharacter({ entity_id: `lock.x${ch}` }), JSON.stringify(ch)).toBe(true);
      expect(payloadHasControlCharacter({ a: [{ b: `${ch}x` }] }), JSON.stringify(ch)).toBe(true);
      expect(payloadHasControlCharacter({ [`${ch}lock.x`]: 1 }), JSON.stringify(ch)).toBe(true);
    }
    expect(payloadHasControlCharacter({ entity_id: "light.x", name: "Küche – Licht", n: 3 })).toBe(false);
  });

  test("an old-style group may hold the car, so it reaches unnamed entities", () => {
    expect(serviceCallReach({ entity_id: "group.garage" }).broad).toBe(true);
    expect(serviceCallReach({ entity_id: ["light.a", "Group.X"] }).broad).toBe(true);
    expect(mayReachVehicleControl(serviceCallReach({ entity_id: "group.garage" }))).toBe(true);
  });

  test("a light alone never needs the cars", () => {
    expect(mayReachVehicleControl(serviceCallReach({ entity_id: ["light.a", "light.b"], brightness: 80 }))).toBe(false);
  });

  test("an area, a device, a floor, a label or all reach unnamed entities", () => {
    for (const p of [{ area_id: "g" }, { target: { device_id: "d" } }, { x: { floor_id: "f" } }, { label_id: ["l"] }, { entity_id: "ALL" }]) {
      expect(serviceCallReach(p).broad, JSON.stringify(p)).toBe(true);
    }
    expect(serviceCallReach({ entity_id: "none" }).broad).toBe(false);
  });
});

test("the family's poll carries the charge switch", () => {
  const ids = collectUsedEntityIds(
    "fam",
    { catalogue: [], vehicles: [{ config: { battery_level: "sensor.b", charge_switch_entity: "switch.model_y_charger" } }], mediaPlayers: [] },
    null,
  );
  expect(ids.has("switch.model_y_charger")).toBe(true);
});

test.describe("pluggedInOf", () => {
  const read = (config: Record<string, string>, states: Record<string, string>) => {
    const map = new Map(Object.entries(states).map(([id, state]) => [id, { entity_id: id, state }]));
    return pluggedInOf(config, readVehicle(config, map));
  };

  test("a plug entity answers when there is one", () => {
    expect(read({ plugged_in: "binary_sensor.plug" }, { "binary_sensor.plug": "off" })).toBe(false);
    expect(read({ plugged_in: "binary_sensor.plug" }, { "binary_sensor.plug": "on" })).toBe(true);
  });

  test("a plug entity with no reading is unknown, not unplugged", () => {
    expect(read({ plugged_in: "binary_sensor.plug" }, { "binary_sensor.plug": "unavailable" })).toBeNull();
    expect(read({ plugged_in: "binary_sensor.plug", charging_state: "sensor.cs" }, { "sensor.cs": "complete" })).toBeNull();
  });

  test("without one, the Tesla charging state tells", () => {
    expect(read({ charging_state: "sensor.cs" }, { "sensor.cs": "disconnected" })).toBe(false);
    expect(read({ charging_state: "sensor.cs" }, { "sensor.cs": "complete" })).toBe(true);
    for (const s of ["starting", "charging", "stopped", "no_power", "Charging"]) {
      expect(read({ charging_state: "sensor.cs" }, { "sensor.cs": s })).toBe(true);
    }
  });

  test("a binary charging sensor says nothing about the plug", () => {
    expect(read({ charging_state: "binary_sensor.cs" }, { "binary_sensor.cs": "off" })).toBeNull();
    expect(read({ charging_state: "sensor.cs" }, { "sensor.cs": "unavailable" })).toBeNull();
    expect(read({}, {})).toBeNull();
  });
});

test.describe("vehicleZone", () => {
  const zone = (id: string | undefined, state?: string) =>
    vehicleZone(id, state === undefined ? undefined : { state });

  test("home and away", () => {
    expect(zone("device_tracker.car", "home")).toEqual({ kind: "home" });
    expect(zone("device_tracker.car", "not_home")).toEqual({ kind: "away" });
    expect(zone("person.car", "home")).toEqual({ kind: "home" });
  });

  test("a named zone keeps the name as Home Assistant spells it", () => {
    expect(zone("device_tracker.car", "Arbeit")).toEqual({ kind: "zone", name: "Arbeit" });
    expect(zone("device_tracker.car", "Grandma's")).toEqual({ kind: "zone", name: "Grandma's" });
  });

  test("no reading, another domain, or coordinates are no location at all", () => {
    expect(zone("device_tracker.car", "unavailable")).toBeNull();
    expect(zone("device_tracker.car", "unknown")).toBeNull();
    expect(zone("sensor.x", "Arbeit")).toBeNull();
    expect(zone("sensor.car_location", "52.52,13.40")).toBeNull();
    expect(zone("device_tracker.car", "52.52, 13.40")).toBeNull();
    expect(zone("device_tracker.car", "-33.9,151.2")).toBeNull();
    expect(zone(undefined)).toBeNull();
    expect(zone("device_tracker.car")).toBeNull();
  });
});

test.describe("chargeEtaClock", () => {
  const NOW = new Date("2026-12-07T21:00:00Z"); // a Monday, 22:00 in Berlin

  test("finishing today is a time alone", () => {
    expect(chargeEtaClock(100, NOW, "de-DE", "Europe/Berlin")).toEqual({ time: "23:40", day: null });
  });

  test("finishing tomorrow names the day", () => {
    // "Di." in browsers, "Di" in Node's ICU: the runtime's own short Tuesday.
    const tuesday = new Intl.DateTimeFormat("de-DE", { weekday: "short", timeZone: "Europe/Berlin" }).format(
      new Date("2026-12-08T07:00:00Z"),
    );
    expect(tuesday).toMatch(/^Di\.?$/);
    expect(chargeEtaClock(600, NOW, "de-DE", "Europe/Berlin")).toEqual({ time: "08:00", day: tuesday });
  });

  test("no estimate is no clock", () => {
    expect(chargeEtaClock(0, NOW, "de-DE", "Europe/Berlin")).toBeNull();
  });
});
