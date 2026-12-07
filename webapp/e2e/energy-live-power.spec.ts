import { test, expect } from "@playwright/test";
import { genericHaEnergyDriver } from "../src/plugins/energy/drivers/generic-ha-energy";
import { isEnergyConfigured, livePower, livePowerEntityIds, readPowerW } from "../src/plugins/energy/live-power";
import type { EnergyConfig } from "../src/types/home-assistant";

/*
  The energy page's live figures, read from the configured sensors
  (plugins/energy/live-power.ts): the combined grid sensor is fetched, a
  house sensor is the house figure, a sensor without a reading is null rather
  than 0, and a power in kW is read as kW. The page itself is rendered in
  energy-live-figures.spec.ts.
*/

type Entity = { entity_id: string; state: string; attributes: Record<string, unknown> };
const ent = (entity_id: string, state: string, unit?: string): Entity => ({
  entity_id,
  state,
  attributes: unit ? { unit_of_measurement: unit } : {},
});
const map = (...entities: Entity[]) => new Map(entities.map((e) => [e.entity_id, e]));

test.describe("live figures (pure)", () => {
  test("the combined grid sensor is fetched, and read in its own unit", () => {
    const config: EnergyConfig = { solar_power: "sensor.solar", grid_power: "sensor.grid" };
    expect(livePowerEntityIds(config)).toContain("sensor.grid");
    const live = livePower(config, map(ent("sensor.solar", "1200", "W"), ent("sensor.grid", "3.2", "kW")));
    expect(live.grid).toBe(3200);
    // House = grid + solar - battery.
    expect(live.home).toBe(4400);
    const exporting = livePower(config, map(ent("sensor.solar", "5000", "W"), ent("sensor.grid", "-1.5", "kW")));
    expect(exporting.grid).toBe(-1500);
    expect(exporting.home).toBe(3500);
  });

  test("a configured house sensor is the house figure", () => {
    const config: EnergyConfig = { solar_power: "sensor.solar", grid_power: "sensor.grid", home_consumption: "sensor.house" };
    const live = livePower(config, map(ent("sensor.solar", "1200", "W"), ent("sensor.grid", "300", "W"), ent("sensor.house", "1.75", "kW")));
    expect(live.home).toBe(1750);
  });

  test("a sensor without a reading is null, not 0, and so is a figure made from it", () => {
    const config: EnergyConfig = { solar_power: "sensor.solar", grid_power: "sensor.grid", battery_soc: "sensor.soc" };
    const live = livePower(config, map(ent("sensor.solar", "unavailable"), ent("sensor.grid", "300", "W"), ent("sensor.soc", "unknown")));
    expect(live.solar).toBeNull();
    expect(live.batterySoc).toBeNull();
    expect(live.grid).toBe(300);
    expect(live.home).toBeNull();
    // A sensor missing from Home Assistant's answer has no reading either.
    expect(livePower(config, map()).grid).toBeNull();
  });

  test("power units: W, kW, MW, mW, none", () => {
    expect(readPowerW(ent("a", "250", "W"))).toBe(250);
    expect(readPowerW(ent("a", "2.5", "kW"))).toBe(2500);
    expect(readPowerW(ent("a", "0.001", "MW"))).toBe(1000);
    expect(readPowerW(ent("a", "500", "mW"))).toBe(0.5);
    expect(readPowerW(ent("a", "42"))).toBe(42);
    expect(readPowerW(ent("a", "unavailable", "W"))).toBeNull();
  });

  test("the driver's predicate is the page's", () => {
    expect(genericHaEnergyDriver.isConfigured).toBe(isEnergyConfigured);
  });
});
