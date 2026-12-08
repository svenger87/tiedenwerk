import { test, expect } from "@playwright/test";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { NextRequest } from "next/server";
import { POST as servicesPost } from "../src/app/api/homeassistant/services/route";
import { checkVehicleCommand, type GuardVehicleRow } from "../src/lib/vehicles/control-guard";
import {
  ENTITY_DEVICES_FAILURE_TTL_MS,
  ENTITY_DEVICES_TTL_MS,
  familyEntityDevices,
  invalidateFamilyEntityDevices,
} from "../src/lib/vehicles/device-registry";
import { callHaService } from "../src/lib/home/ha-client";
import { VehicleControlOff } from "../src/lib/home/errors";
import type { EntityDevices } from "../src/plugins/vehicles/config";
import { STUB_DB_ORIGIN, STUB_FAMILY, routeDbAnswer, rows, stubCookie, installRouteDbStub } from "./helpers/route-db-stub";

/**
 * A car's config names a few of its entities; its integration puts many more
 * on the car's Home Assistant device: the horn, sentry mode, the charge-port
 * door, an unconfigured frunk, seat heaters, defrost, a firmware update.
 * While the car's control is off, the server refuses a command to any entity
 * of the car's device(s) in a commandable domain, from the screens and the
 * assistant alike — which entities those are comes from the family's entity
 * registry. When the registry cannot be read, the configured entities are
 * still refused and nothing else is.
 *
 * Three layers: the shared check with a stub registry, the per-family cache,
 * and the screens' route and the assistant's client against a stand-in Home
 * Assistant speaking the WebSocket API.
 */

const FAMILY = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";

const CAR = {
  battery_level: "sensor.model_y_battery",
  locked: "lock.model_y_lock",
  climate_state: "climate.model_y_climate",
  // A phone's tracker: its device is not the car's.
  location: "device_tracker.pixel",
};

/** The registry as Home Assistant lists it (`config/entity_registry/list`). */
const REGISTRY = [
  { entity_id: "sensor.model_y_battery", device_id: "dev-car", platform: "tesla_fleet" },
  { entity_id: "lock.model_y_lock", device_id: "dev-car", platform: "tesla_fleet" },
  { entity_id: "climate.model_y_climate", device_id: "dev-car", platform: "tesla_fleet" },
  { entity_id: "button.model_y_honk_horn", device_id: "dev-car", platform: "tesla_fleet" },
  { entity_id: "switch.model_y_sentry_mode", device_id: "dev-car", platform: "tesla_fleet" },
  { entity_id: "cover.model_y_charge_port_door", device_id: "dev-car", platform: "tesla_fleet" },
  { entity_id: "cover.model_y_frunk", device_id: "dev-car", platform: "tesla_fleet" },
  { entity_id: "select.model_y_seat_heater_left", device_id: "dev-car", platform: "tesla_fleet" },
  { entity_id: "switch.model_y_defrost", device_id: "dev-car", platform: "tesla_fleet" },
  { entity_id: "update.model_y_software", device_id: "dev-car", platform: "tesla_fleet" },
  { entity_id: "media_player.model_y_media", device_id: "dev-car", platform: "tesla_fleet" },
  // The same car's charging, on a device of its own (as some integrations split it).
  { entity_id: "number.model_y_charge_limit", device_id: "dev-car-charge", platform: "tesla_fleet" },
  { entity_id: "cover.model_y_charge_port", device_id: "dev-car-charge", platform: "tesla_fleet" },
  { entity_id: "device_tracker.pixel", device_id: "dev-phone", platform: "mobile_app" },
  { entity_id: "button.pixel_ring", device_id: "dev-phone", platform: "mobile_app" },
  { entity_id: "button.doorbell_chime", device_id: "dev-doorbell", platform: "reolink" },
  { entity_id: "switch.garden_pump", device_id: "dev-garden", platform: "shelly" },
  { entity_id: "light.kitchen", device_id: "dev-kitchen", platform: "hue" },
  // A wall connector: its charge switch and power sensor are in the car's
  // config, its current limit is not.
  { entity_id: "switch.wallbox_charging", device_id: "dev-wallbox", platform: "tesla_wall_connector" },
  { entity_id: "sensor.wallbox_power", device_id: "dev-wallbox", platform: "tesla_wall_connector" },
  { entity_id: "number.wallbox_current", device_id: "dev-wallbox", platform: "tesla_wall_connector" },
  // evcc's loadpoint: the charging power in the config, the mode select beside it.
  { entity_id: "sensor.evcc_charge_power", device_id: "dev-evcc", platform: "evcc_intg" },
  { entity_id: "select.evcc_loadpoint_mode", device_id: "dev-evcc", platform: "evcc_intg" },
  // evcc also reports the connected vehicle's range and odometer, on the same device.
  { entity_id: "sensor.evcc_vehicle_range", device_id: "dev-evcc", platform: "evcc_intg" },
  { entity_id: "sensor.evcc_vehicle_odometer", device_id: "dev-evcc", platform: "evcc_intg" },
  // A Powerwall on the same Tesla account: same integration, its own device.
  { entity_id: "number.powerwall_backup_reserve", device_id: "dev-powerwall", platform: "tesla_fleet" },
  { entity_id: "select.powerwall_operation_mode", device_id: "dev-powerwall", platform: "tesla_fleet" },
  // A Renault whose tyres come from BLE sensors and doors from MQTT.
  { entity_id: "sensor.zoe_battery", device_id: "dev-renault", platform: "renault" },
  { entity_id: "sensor.zoe_mileage", device_id: "dev-renault", platform: "renault" },
  { entity_id: "button.zoe_start_charge", device_id: "dev-renault", platform: "renault" },
  { entity_id: "sensor.tpms_fl_pressure", device_id: "dev-tpms-fl", platform: "bthome" },
  { entity_id: "binary_sensor.zoe_doors_mqtt", device_id: "dev-mqtt-doors", platform: "mqtt" },
  // A Zaptec charger whose cable lock was named as the car's lock.
  { entity_id: "lock.zaptec_cable", device_id: "dev-zaptec", platform: "zaptec" },
  { entity_id: "switch.zaptec_charging", device_id: "dev-zaptec", platform: "zaptec" },
  // A car through Tessie.
  { entity_id: "sensor.tessie_battery", device_id: "dev-tessie-car", platform: "tessie" },
  { entity_id: "button.tessie_honk", device_id: "dev-tessie-car", platform: "tessie" },
  // A home battery whose level a generic car's config was pointed at.
  { entity_id: "sensor.zendure_level", device_id: "dev-zendure", platform: "zendure_ha" },
  { entity_id: "select.zendure_mode", device_id: "dev-zendure", platform: "zendure_ha" },
  // The house's climate sensors and a weather station.
  { entity_id: "sensor.garage_temperature", device_id: "dev-garage", platform: "shelly" },
  { entity_id: "switch.garage_fan", device_id: "dev-garage", platform: "shelly" },
  { entity_id: "media_player.kitchen", device_id: "dev-kitchen-speaker", platform: "sonos" },
  { entity_id: "switch.no_device", device_id: null, platform: "template" },
];

const registryMap = (): EntityDevices =>
  new Map(REGISTRY.filter((e) => e.device_id).map((e) => [e.entity_id, { device: e.device_id as string, platform: e.platform }]));

/** The car's own entities, by the call a screen or the assistant would make. */
const CAR_DEVICE_CALLS: Array<[string, string]> = [
  ["button", "button.model_y_honk_horn"],
  ["switch", "switch.model_y_sentry_mode"],
  ["cover", "cover.model_y_charge_port_door"],
  ["cover", "cover.model_y_frunk"],
  ["select", "select.model_y_seat_heater_left"],
  ["switch", "switch.model_y_defrost"],
  ["update", "update.model_y_software"],
  // The car's own media player: volume while driving is a command to the car.
  ["media_player", "media_player.model_y_media"],
];

function vehiclesLoader(rows: GuardVehicleRow[]) {
  const asked: string[] = [];
  return { asked, load: async (familyId: string) => (asked.push(familyId), rows) };
}

function devicesLoader(answer: EntityDevices | null | Error) {
  const asked: string[] = [];
  return {
    asked,
    load: async (familyId: string) => {
      asked.push(familyId);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

test.describe("checkVehicleCommand and the car's device", () => {
  test("with control off, every entity of the car's device is refused, named in the config or not", async () => {
    const cars = vehiclesLoader([{ nickname: "Model Y", config: CAR }]);
    const devices = devicesLoader(registryMap());
    for (const [domain, entity_id] of CAR_DEVICE_CALLS) {
      expect(await checkVehicleCommand(FAMILY, domain, { entity_id }, cars.load, devices.load), entity_id).toEqual({
        ok: false,
        reason: "control_off",
        nickname: "Model Y",
      });
    }
    expect(new Set(devices.asked)).toEqual(new Set([FAMILY]));
  });

  test("with control on, the car's device takes commands", async () => {
    const cars = vehiclesLoader([{ nickname: "Model Y", config: { ...CAR, allow_control: true } }]);
    const devices = devicesLoader(registryMap());
    for (const [domain, entity_id] of CAR_DEVICE_CALLS) {
      expect(await checkVehicleCommand(FAMILY, domain, { entity_id }, cars.load, devices.load), entity_id).toEqual({ ok: true });
    }
    // No car has control off: the registry is not needed.
    expect(devices.asked).toEqual([]);
  });

  test("an entity on another device goes, a phone's tracker in the config does not make the phone the car's", async () => {
    const cars = vehiclesLoader([{ nickname: "Model Y", config: CAR }]);
    const devices = devicesLoader(registryMap());
    for (const [domain, entity_id] of [
      ["button", "button.doorbell_chime"],
      ["switch", "switch.garden_pump"],
      ["switch", "switch.no_device"],
      ["switch", "switch.not_in_registry"],
      ["button", "button.pixel_ring"],
    ]) {
      expect(await checkVehicleCommand(FAMILY, domain, { entity_id }, cars.load, devices.load), entity_id).toEqual({ ok: true });
    }
  });

  test("a list mixing another device and the car's horn is refused", async () => {
    const cars = vehiclesLoader([{ nickname: "Model Y", config: CAR }]);
    const devices = devicesLoader(registryMap());
    const verdict = await checkVehicleCommand(FAMILY, "homeassistant", { entity_id: ["switch.garden_pump", "button.model_y_honk_horn"] }, cars.load, devices.load);
    expect(verdict.ok).toBe(false);
  });

  test("the registry's ids are read as Home Assistant reads them", async () => {
    const cars = vehiclesLoader([{ nickname: "Model Y", config: { ...CAR, locked: "LOCK.Model_Y_Lock" } }]);
    const devices = devicesLoader(registryMap());
    const verdict = await checkVehicleCommand(FAMILY, "button", { entity_id: "button.model_y_honk_horn" }, cars.load, devices.load);
    expect(verdict.ok).toBe(false);
  });

  for (const [what, answer] of [
    ["unreadable", null],
    ["throwing", new Error("socket closed")],
  ] as const) {
    test(`registry ${what}: the configured entities are still refused, everything else goes`, async () => {
      const cars = vehiclesLoader([{ nickname: "Model Y", config: CAR }]);
      const devices = devicesLoader(answer);
      expect((await checkVehicleCommand(FAMILY, "lock", { entity_id: "lock.model_y_lock" }, cars.load, devices.load)).ok).toBe(false);
      expect((await checkVehicleCommand(FAMILY, "climate", { entity_id: "climate.model_y_climate" }, cars.load, devices.load)).ok).toBe(false);
      expect(await checkVehicleCommand(FAMILY, "button", { entity_id: "button.model_y_honk_horn" }, cars.load, devices.load)).toEqual({ ok: true });
      expect(await checkVehicleCommand(FAMILY, "switch", { entity_id: "switch.garden_pump" }, cars.load, devices.load)).toEqual({ ok: true });
    });
  }

  test("a configured entity is refused without asking the registry", async () => {
    const cars = vehiclesLoader([{ nickname: "Model Y", config: CAR }]);
    const devices = devicesLoader(new Error("must not be asked"));
    expect((await checkVehicleCommand(FAMILY, "lock", { entity_id: "lock.model_y_lock" }, cars.load, devices.load)).ok).toBe(false);
    expect(devices.asked).toEqual([]);
  });

  test("a light never waits on the cars or the registry", async () => {
    const cars = vehiclesLoader([{ nickname: "Model Y", config: CAR }]);
    const devices = devicesLoader(new Error("must not be asked"));
    expect(await checkVehicleCommand(FAMILY, "light", { entity_id: "light.kitchen", brightness_pct: 30 }, cars.load, devices.load)).toEqual({ ok: true });
    expect(cars.asked).toEqual([]);
    expect(devices.asked).toEqual([]);
  });

  test("a family without cars never asks the registry", async () => {
    const cars = vehiclesLoader([]);
    const devices = devicesLoader(new Error("must not be asked"));
    expect(await checkVehicleCommand(FAMILY, "button", { entity_id: "button.model_y_honk_horn" }, cars.load, devices.load)).toEqual({ ok: true });
    expect(devices.asked).toEqual([]);
  });

  test("two cars: only the one with control off guards its device", async () => {
    const cars = vehiclesLoader([
      { nickname: "Model Y", config: { ...CAR, allow_control: true } },
      { nickname: "Pump car", config: { battery_level: "switch.garden_pump" } },
    ]);
    const devices = devicesLoader(registryMap());
    expect(await checkVehicleCommand(FAMILY, "button", { entity_id: "button.model_y_honk_horn" }, cars.load, devices.load)).toEqual({ ok: true });
    expect(await checkVehicleCommand(FAMILY, "switch", { entity_id: "switch.garden_pump" }, cars.load, devices.load)).toEqual({
      ok: false,
      reason: "control_off",
      nickname: "Pump car",
    });
  });
});

test.describe("only the car's own entities make a device the car's", () => {
  const WALLBOX_CAR = {
    ...CAR,
    charge_switch_entity: "switch.wallbox_charging",
    charger_power: "sensor.evcc_charge_power",
    charging_rate: "sensor.wallbox_power",
    inside_temperature: "sensor.garage_temperature",
  };

  test("a wallbox's current limit goes with control off, the charge switch it carries is refused", async () => {
    const cars = vehiclesLoader([{ nickname: "Model Y", config: WALLBOX_CAR }]);
    const devices = devicesLoader(registryMap());
    expect(await checkVehicleCommand(FAMILY, "number", { entity_id: "number.wallbox_current", value: 16 }, cars.load, devices.load)).toEqual({ ok: true });
    expect(await checkVehicleCommand(FAMILY, "switch", { entity_id: "switch.wallbox_charging" }, cars.load, devices.load)).toEqual({
      ok: false,
      reason: "control_off",
      nickname: "Model Y",
    });
  });

  test("evcc's mode select next to the charging power goes", async () => {
    const cars = vehiclesLoader([{ nickname: "Model Y", config: WALLBOX_CAR }]);
    const devices = devicesLoader(registryMap());
    expect(
      await checkVehicleCommand(FAMILY, "select", { entity_id: "select.evcc_loadpoint_mode", option: "pv" }, cars.load, devices.load),
    ).toEqual({ ok: true });
  });

  test("an inside temperature read off the garage does not make the garage the car's", async () => {
    const cars = vehiclesLoader([{ nickname: "Model Y", config: WALLBOX_CAR }]);
    const devices = devicesLoader(registryMap());
    expect(await checkVehicleCommand(FAMILY, "switch", { entity_id: "switch.garage_fan" }, cars.load, devices.load)).toEqual({ ok: true });
  });

  test("the car's horn, on the device of its lock, is still refused", async () => {
    const cars = vehiclesLoader([{ nickname: "Model Y", config: WALLBOX_CAR }]);
    const devices = devicesLoader(registryMap());
    expect(await checkVehicleCommand(FAMILY, "button", { entity_id: "button.model_y_honk_horn" }, cars.load, devices.load)).toEqual({
      ok: false,
      reason: "control_off",
      nickname: "Model Y",
    });
  });

  test("a generic car with only a battery on a car integration: the horn on that device is refused", async () => {
    const cars = vehiclesLoader([{ nickname: "Model Y", config: { battery_level: "sensor.model_y_battery" } }]);
    const devices = devicesLoader(registryMap());
    expect(await checkVehicleCommand(FAMILY, "button", { entity_id: "button.model_y_honk_horn" }, cars.load, devices.load)).toEqual({
      ok: false,
      reason: "control_off",
      nickname: "Model Y",
    });
  });

  test("a battery level read off a home battery does not make the home battery the car's", async () => {
    const cars = vehiclesLoader([{ nickname: "Zoe", config: { battery_level: "sensor.zendure_level" } }]);
    const devices = devicesLoader(registryMap());
    expect(await checkVehicleCommand(FAMILY, "select", { entity_id: "select.zendure_mode", option: "smart" }, cars.load, devices.load)).toEqual({
      ok: true,
    });
  });

  test("a charge limit on a second device of the body's integration brings it in: its charge-port door is refused", async () => {
    // Some car integrations put charging on a device of its own.
    const cars = vehiclesLoader([
      { nickname: "Model Y", config: { locked: "lock.model_y_lock", charge_limit: "number.model_y_charge_limit" } },
    ]);
    const devices = devicesLoader(registryMap());
    expect((await checkVehicleCommand(FAMILY, "cover", { entity_id: "cover.model_y_charge_port" }, cars.load, devices.load)).ok).toBe(false);
  });

  test("charging power on a wall connector next to a car-integration lock: the wallbox's current limit goes", async () => {
    const cars = vehiclesLoader([
      { nickname: "Model Y", config: { locked: "lock.model_y_lock", charger_power: "sensor.wallbox_power" } },
    ]);
    const devices = devicesLoader(registryMap());
    expect(await checkVehicleCommand(FAMILY, "number", { entity_id: "number.wallbox_current", value: 16 }, cars.load, devices.load)).toEqual({
      ok: true,
    });
  });

  test("a speaker that is not the car's takes its volume with the car's control off", async () => {
    const cars = vehiclesLoader([{ nickname: "Model Y", config: CAR }]);
    const devices = devicesLoader(registryMap());
    expect(
      await checkVehicleCommand(FAMILY, "media_player", { entity_id: "media_player.kitchen", volume_level: 0.3 }, cars.load, devices.load),
    ).toEqual({ ok: true });
  });

  test("a generic car reading its range and odometer from evcc: evcc's mode select goes with control off", async () => {
    // And with a body on a car integration beside it: evcc is never pulled in.
    const withBody = vehiclesLoader([
      { nickname: "Zoe", config: { locked: "lock.model_y_lock", battery_range: "sensor.evcc_vehicle_range", odometer: "sensor.evcc_vehicle_odometer" } },
    ]);
    expect(
      await checkVehicleCommand(FAMILY, "select", { entity_id: "select.evcc_loadpoint_mode", option: "pv" }, withBody.load, devicesLoader(registryMap()).load),
    ).toEqual({ ok: true });
    const cars = vehiclesLoader([
      { nickname: "Zoe", config: { battery_range: "sensor.evcc_vehicle_range", odometer: "sensor.evcc_vehicle_odometer" } },
    ]);
    const devices = devicesLoader(registryMap());
    expect(
      await checkVehicleCommand(FAMILY, "select", { entity_id: "select.evcc_loadpoint_mode", option: "pv" }, cars.load, devices.load),
    ).toEqual({ ok: true });
  });

  test("a Tesla whose charge limit points at the Powerwall: the Powerwall is over-guarded by design, the horn refused", async () => {
    // Same integration as the car's body, so its device counts as the car's:
    // failing closed costs a Powerwall setting while the car's control is
    // off; failing open could cost a car's split charging device.
    const cars = vehiclesLoader([
      { nickname: "Model Y", config: { locked: "lock.model_y_lock", charge_limit: "number.powerwall_backup_reserve" } },
    ]);
    const devices = devicesLoader(registryMap());
    expect(
      (await checkVehicleCommand(FAMILY, "select", { entity_id: "select.powerwall_operation_mode", option: "self_consumption" }, cars.load, devices.load)).ok,
    ).toBe(false);
    expect(await checkVehicleCommand(FAMILY, "button", { entity_id: "button.model_y_honk_horn" }, cars.load, devices.load)).toEqual({
      ok: false,
      reason: "control_off",
      nickname: "Model Y",
    });
  });

  test("a lock on a charger's integration never makes the charger the car's", async () => {
    // A wall connector's entity named as the lock by mistake: the deny list holds.
    const cars = vehiclesLoader([{ nickname: "Model Y", config: { locked: "switch.wallbox_charging" } }]);
    const devices = devicesLoader(registryMap());
    expect(await checkVehicleCommand(FAMILY, "number", { entity_id: "number.wallbox_current", value: 16 }, cars.load, devices.load)).toEqual({
      ok: true,
    });
  });

  for (const [what, body] of [
    ["tyres from BLE sensors", { tire_pressure_fl: "sensor.tpms_fl_pressure" }],
    ["doors from MQTT", { doors: "binary_sensor.zoe_doors_mqtt" }],
  ] as const) {
    test(`a car integration's device counts with ${what} beside it: its charge button is refused`, async () => {
      const cars = vehiclesLoader([
        { nickname: "Zoe", config: { ...body, battery_level: "sensor.zoe_battery", odometer: "sensor.zoe_mileage" } },
      ]);
      const devices = devicesLoader(registryMap());
      expect((await checkVehicleCommand(FAMILY, "button", { entity_id: "button.zoe_start_charge" }, cars.load, devices.load)).ok).toBe(false);
    });
  }

  test("a charger's cable lock named as the car's lock: the charger's device is not pulled in, the lock itself is refused", async () => {
    const cars = vehiclesLoader([{ nickname: "Zoe", config: { locked: "lock.zaptec_cable" } }]);
    const devices = devicesLoader(registryMap());
    expect(await checkVehicleCommand(FAMILY, "switch", { entity_id: "switch.zaptec_charging" }, cars.load, devices.load)).toEqual({ ok: true });
    expect((await checkVehicleCommand(FAMILY, "lock", { entity_id: "lock.zaptec_cable" }, cars.load, devices.load)).ok).toBe(false);
  });

  test("a car through Tessie with only a battery: the horn on that device is refused", async () => {
    const cars = vehiclesLoader([{ nickname: "Model 3", config: { battery_level: "sensor.tessie_battery" } }]);
    const devices = devicesLoader(registryMap());
    expect((await checkVehicleCommand(FAMILY, "button", { entity_id: "button.tessie_honk" }, cars.load, devices.load)).ok).toBe(false);
  });

  test("fans and vacuums never read the cars", async () => {
    const cars = vehiclesLoader([{ nickname: "Model Y", config: CAR }]);
    const devices = devicesLoader(new Error("must not be asked"));
    expect(await checkVehicleCommand(FAMILY, "fan", { entity_id: "fan.bedroom", percentage: 40 }, cars.load, devices.load)).toEqual({ ok: true });
    expect(await checkVehicleCommand(FAMILY, "vacuum", { entity_id: "vacuum.robbie" }, cars.load, devices.load)).toEqual({ ok: true });
    expect(cars.asked).toEqual([]);
  });
});

/**
 * A car whose config names only sensors (a generic EV: battery, range) holds
 * no commandable entity, so only its Home Assistant device is guarded — and a
 * call aimed at an area, a device, a floor, a label, "all" or an old-style
 * group names no entity to look up there. Such a call is refused while any
 * car with control off holds a guard, whatever the registry says.
 */
const SENSOR_CAR = { battery_level: "sensor.tessie_battery", battery_range: "sensor.zoe_mileage" };

/** Every shape of a call that reaches entities it does not name. */
const BROAD_CALLS: Array<[string, Record<string, unknown>]> = [
  ['entity_id "all"', { entity_id: "all" }],
  ["an area", { area_id: "garage" }],
  ["the car's device", { device_id: "dev-tessie-car" }],
  ["a floor", { floor_id: "ground" }],
  ["a label", { label_id: "car" }],
  ["a target's device", { target: { device_id: ["dev-tessie-car"] } }],
  ["an old-style group", { entity_id: "group.driveway" }],
];

test.describe("a car naming only sensors, control off: broad calls", () => {
  for (const [what, payload] of BROAD_CALLS) {
    test(`${what} is refused`, async () => {
      const cars = vehiclesLoader([{ nickname: "Tessie", config: SENSOR_CAR }]);
      const devices = devicesLoader(registryMap());
      expect(await checkVehicleCommand(FAMILY, "button", payload, cars.load, devices.load)).toEqual({
        ok: false,
        reason: "control_off",
        nickname: "Tessie",
      });
    });

    test(`${what} is refused with the registry unreadable`, async () => {
      for (const answer of [null, new Error("socket closed")]) {
        const cars = vehiclesLoader([{ nickname: "Tessie", config: SENSOR_CAR }]);
        const devices = devicesLoader(answer);
        expect((await checkVehicleCommand(FAMILY, "button", payload, cars.load, devices.load)).ok).toBe(false);
      }
    });

    test(`${what} goes with the car's control on`, async () => {
      const cars = vehiclesLoader([{ nickname: "Tessie", config: { ...SENSOR_CAR, allow_control: true } }]);
      const devices = devicesLoader(registryMap());
      expect(await checkVehicleCommand(FAMILY, "button", payload, cars.load, devices.load)).toEqual({ ok: true });
    });
  }

  test("a single named entity off the car's device still goes", async () => {
    const cars = vehiclesLoader([{ nickname: "Tessie", config: SENSOR_CAR }]);
    const devices = devicesLoader(registryMap());
    expect(await checkVehicleCommand(FAMILY, "button", { entity_id: "button.doorbell_chime" }, cars.load, devices.load)).toEqual({ ok: true });
  });
});

test.describe("the registry cache", () => {
  test.beforeEach(() => {
    invalidateFamilyEntityDevices(FAMILY);
    invalidateFamilyEntityDevices(OTHER);
  });

  function stubRegistry(answer: unknown | Error = REGISTRY) {
    const connected: string[] = [];
    const fetched: string[] = [];
    let clock = 1_000_000;
    const options = (familyId: string) => ({
      connect: async () => {
        connected.push(familyId);
        return { base: new URL(`http://${familyId}.ha.invalid`), token: `token-${familyId}` };
      },
      fetchRegistry: async (base: URL) => {
        fetched.push(base.hostname);
        if (answer instanceof Error) throw answer;
        return answer;
      },
      now: () => clock,
    });
    return { connected, fetched, options, advance: (ms: number) => (clock += ms) };
  }

  test("a hit within five minutes does not ask again; after it, it does", async () => {
    const r = stubRegistry();
    const first = await familyEntityDevices(FAMILY, r.options(FAMILY));
    expect(first?.get("button.model_y_honk_horn")).toEqual({ device: "dev-car", platform: "tesla_fleet" });
    r.advance(ENTITY_DEVICES_TTL_MS - 1);
    await familyEntityDevices(FAMILY, r.options(FAMILY));
    expect(r.fetched).toHaveLength(1);
    r.advance(2);
    await familyEntityDevices(FAMILY, r.options(FAMILY));
    expect(r.fetched).toHaveLength(2);
  });

  test("calls at the same moment share one read", async () => {
    const r = stubRegistry();
    await Promise.all([1, 2, 3].map(() => familyEntityDevices(FAMILY, r.options(FAMILY))));
    expect(r.fetched).toHaveLength(1);
  });

  test("a change to the cars drops the family's map", async () => {
    const r = stubRegistry();
    await familyEntityDevices(FAMILY, r.options(FAMILY));
    invalidateFamilyEntityDevices(FAMILY);
    await familyEntityDevices(FAMILY, r.options(FAMILY));
    expect(r.fetched).toHaveLength(2);
  });

  test("each family's map comes from its own Home Assistant, never another's", async () => {
    const r = stubRegistry();
    await familyEntityDevices(FAMILY, r.options(FAMILY));
    await familyEntityDevices(FAMILY, r.options(FAMILY));
    expect(r.connected).toEqual([FAMILY]);
    expect(r.fetched).toEqual([`${FAMILY}.ha.invalid`]);
    // Another family's cache entry is its own: FAMILY's map does not answer for it.
    await familyEntityDevices(OTHER, r.options(OTHER));
    expect(r.connected).toEqual([FAMILY, OTHER]);
    expect(r.fetched).toEqual([`${FAMILY}.ha.invalid`, `${OTHER}.ha.invalid`]);
  });

  test("a failure is null, logged, and not asked again for half a minute", async () => {
    const r = stubRegistry(new Error("socket closed"));
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args.join(" "));
    try {
      expect(await familyEntityDevices(FAMILY, r.options(FAMILY))).toBeNull();
      expect(await familyEntityDevices(FAMILY, r.options(FAMILY))).toBeNull();
      expect(r.fetched).toHaveLength(1);
      r.advance(ENTITY_DEVICES_FAILURE_TTL_MS + 1);
      expect(await familyEntityDevices(FAMILY, r.options(FAMILY))).toBeNull();
      expect(r.fetched).toHaveLength(2);
    } finally {
      console.warn = warn;
    }
    expect(warnings.length).toBe(2);
    expect(warnings[0]).toContain("entity registry could not be read");
  });

  test("an answer that is not a list is a failure, not an empty registry", async () => {
    const r = stubRegistry({ unexpected: true });
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(await familyEntityDevices(FAMILY, r.options(FAMILY))).toBeNull();
    } finally {
      console.warn = warn;
    }
  });
});

/* ── Against a stand-in Home Assistant speaking the WebSocket API ─────────── */

interface FakeHa {
  url: string;
  registryReads: number;
  connections: number;
  fail: boolean;
  close: () => Promise<void>;
}

async function fakeHa(): Promise<FakeHa> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const state: FakeHa = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    registryReads: 0,
    connections: 0,
    fail: false,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
  server.on("connection", (socket: WebSocket) => {
    state.connections += 1;
    socket.send(JSON.stringify({ type: "auth_required" }));
    socket.on("message", (raw) => {
      const frame = JSON.parse(raw.toString()) as { type: string; id?: number };
      if (frame.type === "auth") return void socket.send(JSON.stringify({ type: "auth_ok" }));
      if (frame.type === "config/entity_registry/list") {
        state.registryReads += 1;
        if (state.fail) {
          socket.send(JSON.stringify({ id: frame.id, type: "result", success: false, error: { message: "unknown command" } }));
        } else {
          socket.send(JSON.stringify({ id: frame.id, type: "result", success: true, result: REGISTRY }));
        }
      }
    });
  });
  return state;
}

test.describe("the screens' route and the assistant, end to end", () => {
  installRouteDbStub();
  const realFetch = globalThis.fetch;
  let ha: FakeHa;
  let other: FakeHa;
  let upstream: string[] = [];
  let vehicleFamilies: string[] = [];
  let vehicles: Array<{ family_id: string; nickname: string; config: unknown }> = [];

  test.beforeAll(async () => {
    ha = await fakeHa();
    other = await fakeHa();
  });
  test.afterAll(async () => {
    await ha.close();
    await other.close();
  });

  test.beforeEach(() => {
    invalidateFamilyEntityDevices(STUB_FAMILY);
    invalidateFamilyEntityDevices(OTHER);
    for (const h of [ha, other]) {
      h.registryReads = 0;
      h.connections = 0;
      h.fail = false;
    }
    upstream = [];
    vehicleFamilies = [];
    vehicles = [
      { family_id: STUB_FAMILY, nickname: "Model Y", config: { ...CAR } },
      // Another family's car: its config, with control off, names the doorbell.
      { family_id: OTHER, nickname: "Not ours", config: { battery_level: "button.doorbell_chime" } },
    ];
    rows.settings.push({ family_id: STUB_FAMILY, key: "home_assistant", value: { url: ha.url, access_token: "long-lived-token" } });
    rows.settings.push({ family_id: OTHER, key: "home_assistant", value: { url: other.url, access_token: "other-token" } });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const href = String(input instanceof Request ? input.url : input);
      const url = new URL(href);
      if (url.origin === STUB_DB_ORIGIN && url.pathname.endsWith("/vehicles")) {
        const family = url.searchParams.get("family_id") ?? "";
        vehicleFamilies.push(family);
        const found = vehicles.filter((v) => family === `eq.${v.family_id}`).map(({ nickname, config }) => ({ nickname, config }));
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

  const press = (entity_id: string, domain = "button", service = "press") =>
    servicesPost(
      new NextRequest("http://localhost/api/homeassistant/services", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: stubCookie },
        body: JSON.stringify({ family_id: STUB_FAMILY, domain, service, entity_id }),
      }),
    );

  test("the horn on the car's device is refused with control off, nothing reaches Home Assistant", async () => {
    const res = await press("button.model_y_honk_horn");
    expect(res.status).toBe(403);
    // The car is named, so the screen's toast can say which one to switch on.
    expect(await res.json()).toEqual({ error: "VEHICLE_CONTROL_OFF", vehicle: "Model Y" });
    expect(upstream).toEqual([]);
    expect(ha.registryReads).toBe(1);
    const update = await press("update.model_y_software", "update", "install");
    expect(update.status).toBe(403);
    expect(upstream).toEqual([]);
  });

  test("with control on, the horn is forwarded", async () => {
    vehicles[0].config = { ...CAR, allow_control: true };
    const res = await press("button.model_y_honk_horn");
    expect(res.status).toBe(200);
    expect(upstream).toEqual([`${ha.url}/api/services/button/press`]);
  });

  test("an entity on another device is forwarded", async () => {
    const res = await press("button.doorbell_chime");
    expect(res.status).toBe(200);
    expect(upstream).toEqual([`${ha.url}/api/services/button/press`]);
  });

  test("registry down: the configured lock is still refused, the horn and the doorbell go", async () => {
    ha.fail = true;
    const warn = console.warn;
    console.warn = () => {};
    try {
      const lock = await press("lock.model_y_lock", "lock", "unlock");
      expect(lock.status).toBe(403);
      expect(upstream).toEqual([]);
      expect((await press("button.model_y_honk_horn")).status).toBe(200);
      expect((await press("button.doorbell_chime")).status).toBe(200);
      expect(upstream).toHaveLength(2);
    } finally {
      console.warn = warn;
    }
  });

  test("within the cache's life the registry is read once", async () => {
    for (let i = 0; i < 4; i += 1) await press("switch.model_y_sentry_mode", "switch", "turn_off");
    await press("button.doorbell_chime");
    expect(ha.registryReads).toBe(1);
    expect(ha.connections).toBe(1);
  });

  test("another family's Home Assistant and cars are never consulted", async () => {
    await press("button.model_y_honk_horn");
    await press("button.doorbell_chime");
    expect(other.connections).toBe(0);
    expect(new Set(vehicleFamilies)).toEqual(new Set([`eq.${STUB_FAMILY}`]));
    // The other family's car names the doorbell with control off; ours does not, so it went.
    expect(upstream).toEqual([`${ha.url}/api/services/button/press`]);
  });

  test("a light reads neither the cars nor the registry", async () => {
    const res = await press("light.kitchen", "light", "turn_on");
    expect(res.status).toBe(200);
    expect(vehicleFamilies).toEqual([]);
    expect(ha.connections).toBe(0);
  });

  test("a car naming only sensors, control off: area, device and \"all\" get 403 VEHICLE_CONTROL_OFF, nothing reaches Home Assistant", async () => {
    vehicles[0].config = { ...SENSOR_CAR };
    const call = (service_data: Record<string, unknown>) =>
      servicesPost(
        new NextRequest("http://localhost/api/homeassistant/services", {
          method: "POST",
          headers: { "content-type": "application/json", cookie: stubCookie },
          body: JSON.stringify({ family_id: STUB_FAMILY, domain: "button", service: "press", service_data }),
        }),
      );
    for (const service_data of [{ entity_id: "all" }, { area_id: "garage" }, { device_id: "dev-tessie-car" }]) {
      const res = await call(service_data);
      expect(res.status, JSON.stringify(service_data)).toBe(403);
      expect(await res.json()).toEqual({ error: "VEHICLE_CONTROL_OFF", vehicle: "Model Y" });
    }
    expect(upstream).toEqual([]);
    vehicles[0].config = { ...SENSOR_CAR, allow_control: true };
    expect((await call({ area_id: "garage" })).status).toBe(200);
    expect(upstream).toEqual([`${ha.url}/api/services/button/press`]);
  });

  test("the assistant's client refuses \"all\" for a car naming only sensors, control off", async () => {
    const sent: string[] = [];
    const io = {
      fetch: (async (input: RequestInfo | URL) => {
        sent.push(String(input));
        return new Response("[]", { status: 200 });
      }) as typeof fetch,
      loadSettings: async () => ({ url: ha.url, access_token: "long-lived-token" }) as never,
      loadVehicles: async () => [{ nickname: "Tessie", config: SENSOR_CAR }],
    };
    await expect(callHaService(STUB_FAMILY, "button", "press", "all", {}, io)).rejects.toBeInstanceOf(VehicleControlOff);
    expect(sent).toEqual([]);
  });

  test("the assistant's client refuses the horn the same way, through its own connection", async () => {
    const sent: string[] = [];
    const io = {
      fetch: (async (input: RequestInfo | URL) => {
        sent.push(String(input));
        return new Response("[]", { status: 200 });
      }) as typeof fetch,
      loadSettings: async () => ({ url: ha.url, access_token: "long-lived-token" }) as never,
      loadVehicles: async () => [{ nickname: "Model Y", config: CAR }],
    };
    await expect(callHaService(STUB_FAMILY, "button", "press", "button.model_y_honk_horn", {}, io)).rejects.toBeInstanceOf(VehicleControlOff);
    expect(sent).toEqual([]);
    expect(ha.registryReads).toBe(1);
    expect(await callHaService(STUB_FAMILY, "button", "press", "button.doorbell_chime", {}, io)).toEqual({ ok: true, status: 200 });
    expect(sent).toHaveLength(1);
    const on = { ...io, loadVehicles: async () => [{ nickname: "Model Y", config: { ...CAR, allow_control: true } }] };
    expect(await callHaService(STUB_FAMILY, "button", "press", "button.model_y_honk_horn", {}, on)).toEqual({ ok: true, status: 200 });
  });
});
