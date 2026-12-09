import { test, expect } from "@playwright/test";
import { includesWallbox, withWallbox, liveEnergy, configuredNodes, energyNowParts, periodFigures, toKWh, type PeriodTotals } from "../src/plugins/energy/model";
import { livePower } from "../src/plugins/energy/live-power";
import { screensaverEnergyFigures } from "../src/lib/screensaver-energy";
import type { EnergyConfig } from "../src/types/home-assistant";

/* The energy model on the shared reader: units, sign and "unknown" read the same everywhere. */

type Entity = { entity_id: string; state: string; attributes: Record<string, unknown> };
const ent = (entity_id: string, state: string, unit?: string): Entity => ({
  entity_id,
  state,
  attributes: unit ? { unit_of_measurement: unit } : {},
});
const map = (...entities: Entity[]) => new Map(entities.map((e) => [e.entity_id, e]));

test.describe("liveEnergy", () => {
  const config: EnergyConfig = { solar_power: "sensor.solar", grid_power: "sensor.grid", home_consumption: "sensor.home" };

  test("units are read through the shared reader", () => {
    const live = liveEnergy(config, map(ent("sensor.solar", "3.2", "kW"), ent("sensor.home", "1100", "W"), ent("sensor.grid", "-1.4", "kW")));
    expect(live.solarW).toBe(3200);
    expect(live.homeW).toBe(1100);
    expect(live.gridW).toBe(-1400);
  });

  test("invert flips one sensor; without it the numbers are today's", () => {
    const entities = map(ent("sensor.solar", "1200", "W"), ent("sensor.home", "900", "W"), ent("sensor.grid", "1.4", "kW"));
    expect(liveEnergy({ ...config, invert: { grid_power: true } }, entities).gridW).toBe(-1400);
    // Literal numbers from the old livePower output for this fixture.
    const plain = liveEnergy(config, entities);
    expect([plain.gridW, plain.solarW, plain.homeW]).toEqual([1400, 1200, 900]);
    expect(livePower(config, entities)).toMatchObject({ grid: 1400, solar: 1200, home: 900, battery: 0 });
  });

  test("an unconfigured battery is absent; a configured, unavailable one is known to exist", () => {
    const entities = map(ent("sensor.solar", "1", "kW"), ent("sensor.grid", "0", "W"), ent("sensor.bat", "unavailable", "W"));
    const without = liveEnergy(config, entities);
    expect(without.nodes.has("battery")).toBe(false);
    expect(without.batteryW).toBeNull();
    const withBat = liveEnergy({ ...config, battery_power: "sensor.bat" }, entities);
    expect(withBat.nodes.has("battery")).toBe(true);
    expect(withBat.batteryW).toBeNull();
    expect(configuredNodes(undefined).size).toBe(0);
  });

  test("home is the balance only when the house sensor is absent and every input is known", () => {
    const c: EnergyConfig = { solar_power: "sensor.solar", grid_power: "sensor.grid", battery_power: "sensor.bat" };
    const known = liveEnergy(c, map(ent("sensor.solar", "2000", "W"), ent("sensor.grid", "500", "W"), ent("sensor.bat", "-300", "W")));
    expect(known.homeW).toBe(2800);
    const unknown = liveEnergy(c, map(ent("sensor.solar", "2000", "W"), ent("sensor.grid", "500", "W"), ent("sensor.bat", "unknown")));
    expect(unknown.homeW).toBeNull();
  });

  test("split sensors combine", () => {
    const c: EnergyConfig = { grid_import_power: "sensor.in", grid_export_power: "sensor.out" };
    expect(liveEnergy(c, map(ent("sensor.in", "100", "W"), ent("sensor.out", "0.4", "kW"))).gridW).toBe(-300);
  });
});

test.describe("energyNowParts", () => {
  test("leaves out unknowns, in the order solar, home, battery, grid", () => {
    const parts = energyNowParts({ solarW: 100, batteryW: null, gridW: -50, homeW: 70, gridToBatteryW: null, socPct: 80, nodes: new Set() });
    expect(parts.map((p) => p.key)).toEqual(["solar", "home", "battery", "grid"]);
    expect(parts[2]).toEqual({ key: "battery", socPct: 80 });
    expect(parts[3]).toEqual({ key: "grid", valueW: 50, direction: "export" });
    const idle = energyNowParts({ solarW: null, batteryW: 0, gridW: 0, homeW: null, gridToBatteryW: null, socPct: null, nodes: new Set() });
    expect(idle).toEqual([{ key: "battery", valueW: 0 }, { key: "grid", valueW: 0 }]);
    const none = energyNowParts({ solarW: null, batteryW: null, gridW: null, homeW: null, gridToBatteryW: null, socPct: null, nodes: new Set() });
    expect(none).toEqual([]);
  });
});

test.describe("period totals", () => {
  const totals: PeriodTotals = { solarKWh: 10, importKWh: 4, exportKWh: 2, batteryInKWh: undefined, batteryOutKWh: undefined, gridToBatteryKWh: undefined };

  test("a Wh counter is converted", () => {
    expect(toKWh(12000, "Wh")).toBe(12);
    expect(toKWh(3, "MWh")).toBe(3000);
    expect(toKWh(5, "kWh")).toBe(5);
    expect(toKWh(5, undefined)).toBe(5);
  });

  test("a missing grid sensor is not 100 % autarky", () => {
    expect(periodFigures({ ...totals, importKWh: null }, {}).autarkyPct).toBeNull();
    expect(periodFigures(totals, {}).autarkyPct).toBeCloseTo(((12 - 4) / 12) * 100);
  });

  test("unconfigured counts as 0, configured without data as unknown", () => {
    const noBattery = { ...totals, batteryInKWh: undefined, batteryOutKWh: undefined };
    expect(periodFigures(noBattery, {}).consumptionKWh).toBe(12);
    expect(periodFigures({ ...totals, batteryInKWh: null, batteryOutKWh: 1 }, {}).consumptionKWh).toBeNull();
    expect(periodFigures({ ...totals, batteryInKWh: null, batteryOutKWh: 1 }, {}).autarkyPct).toBeNull();
    const noExport = periodFigures({ ...noBattery, exportKWh: undefined }, {});
    expect(noExport.consumptionKWh).toBe(14);
    expect(noExport.selfConsumptionPct).toBe(100);
    expect(periodFigures({ ...noBattery, exportKWh: null }, {}).consumptionKWh).toBeNull();
  });

  test("prices: absent is null, 0 is entered; savings needs only the import price", () => {
    expect(periodFigures(totals, {}).costImport).toBeNull();
    expect(periodFigures(totals, { import: 0, export: 0 }).costImport).toBe(0);
    expect(periodFigures(totals, { import: 0.3 }).costImport).toBeCloseTo(1.2);
    expect(periodFigures(totals, { import: 0.3 }).revenueExport).toBeNull();
    expect(periodFigures(totals, { import: 0.3 }).savings).toBeCloseTo(2.4);
    expect(periodFigures(totals, { export: 0.1 }).savings).toBeNull();
  });
});

test.describe("screensaver figures", () => {
  const figures = (config: EnergyConfig, states: ReturnType<typeof ent>[]) =>
    screensaverEnergyFigures(config, liveEnergy(config, new Map(states.map((e) => [e.entity_id, e]))));

  test("a kW grid sensor is 1200 W, not 1", () => {
    expect(figures({ grid_power: "sensor.grid" }, [ent("sensor.grid", "1.2", "kW")]).gridPower).toBe(1200);
    expect(figures({ grid_power: "sensor.grid" }, [ent("sensor.grid", "unavailable", "kW")]).gridPower).toBe("unavailable");
    expect(figures({}, []).gridPower).toBeNull();
    expect(figures({ battery_soc: "sensor.soc" }, [ent("sensor.soc", "64", "%")]).batterySoc).toBe(64);
    expect(figures({ grid_power: "sensor.grid", invert: { grid_power: true } }, [ent("sensor.grid", "1.2", "kW")]).gridPower).toBe(-1200);
  });

  test("the grid from import and export sensors, as the model reads it", () => {
    const f = figures({ grid_import_power: "sensor.imp", grid_export_power: "sensor.exp" }, [ent("sensor.imp", "0", "W"), ent("sensor.exp", "1.5", "kW")]);
    expect(f.gridPower).toBe(-1500);
    expect(f.solarPower).toBeNull();
    expect(f.batterySoc).toBeNull();
  });
});

test.describe("the wallbox and the house sensor", () => {
  const live = liveEnergy({ solar_power: "s", home_consumption: "h" }, new Map([["s", ent("s", "1000", "W")], ["h", ent("h", "1.1", "kW")]]));
  const base: EnergyConfig = { solar_power: "s", home_consumption: "h" };

  test("includes the wallbox (the default, or true): Home is the sensor as it stands", () => {
    expect(withWallbox(live, 7400, base).homeW).toBe(1100);
    expect(withWallbox(live, 7400, { ...base, home_includes_wallbox: true }).homeW).toBe(1100);
    expect(includesWallbox(base)).toBe(true);
  });

  test("does not include it: the car's power is added on top", () => {
    const cfg = { ...base, home_includes_wallbox: false };
    expect(includesWallbox(cfg)).toBe(false);
    expect(withWallbox(live, 7400, cfg).homeW).toBe(8500);
    expect(withWallbox(live, undefined, cfg).homeW).toBe(1100);
    expect(withWallbox(live, null, cfg).homeW).toBe(1100);
  });

  test("a house worked out from the other sensors includes the car whatever the setting says", () => {
    const calc = liveEnergy({ solar_power: "s", grid_power: "g" }, new Map([["s", ent("s", "1000", "W")], ["g", ent("g", "6400", "W")]]));
    expect(withWallbox(calc, 7400, { solar_power: "s", grid_power: "g", home_includes_wallbox: false }).homeW).toBe(calc.homeW);
  });

  test("an unknown house stays unknown", () => {
    const unknown = liveEnergy(base, new Map([["s", ent("s", "1000", "W")], ["h", ent("h", "unavailable", "kW")]]));
    expect(withWallbox(unknown, 7400, { ...base, home_includes_wallbox: false }).homeW).toBeNull();
  });
});
