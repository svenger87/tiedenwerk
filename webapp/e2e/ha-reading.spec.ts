import { test, expect } from "@playwright/test";
import { toEnergyReading } from "../src/lib/integration-energy";
import {
  readEntity,
  toBaseUnit,
  formatEntityReading,
  digitsFor,
} from "../src/lib/ha/reading";

const temp = readEntity({
  state: "21.46",
  attributes: { unit_of_measurement: "°C", device_class: "temperature" },
});
const kw = (state: string, unit: string, deviceClass = "power") =>
  readEntity({ state, attributes: { unit_of_measurement: unit, device_class: deviceClass } });

test.describe("readEntity", () => {
  test("tells unavailable, unknown and absent apart from values", () => {
    expect(readEntity({ state: "unavailable" }).kind).toBe("unavailable");
    expect(readEntity({ state: "unknown" }).kind).toBe("unknown");
    expect(readEntity(undefined).kind).toBe("unavailable");
    expect(readEntity({ state: "" }).kind).toBe("unknown");
  });

  test("reads a number with its unit and class", () => {
    expect(temp).toEqual({
      kind: "number",
      value: 21.46,
      unit: "°C",
      deviceClass: "temperature",
      changedAt: null,
    });
  });

  test("anything else is text, and the change time is carried", () => {
    const r = readEntity({ state: "heat", last_changed: "2026-12-07T10:00:00Z" });
    expect(r).toMatchObject({ kind: "text", value: "heat", changedAt: "2026-12-07T10:00:00Z" });
    expect(readEntity({ state: "1", last_updated: "u" }).changedAt).toBe("u");
  });
});

test.describe("toBaseUnit", () => {
  test("normalises power and energy", () => {
    expect(toBaseUnit(kw("3.2", "kW"))).toEqual({ value: 3200, unit: "W" });
    expect(toBaseUnit(kw("1500", "Wh", "energy"))).toEqual({ value: 1500, unit: "Wh" });
    expect(toBaseUnit(kw("2", "MWh", "energy"))).toEqual({ value: 2_000_000, unit: "Wh" });
  });
  test("leaves everything else alone", () => {
    expect(toBaseUnit(temp)).toBeNull();
    expect(toBaseUnit(readEntity({ state: "unknown" }))).toBeNull();
  });
});

test.describe("formatEntityReading", () => {
  test("formats by locale and unit", () => {
    expect(formatEntityReading(kw("3.2", "kW"), { locale: "de" })).toBe("3,2 kW");
    expect(formatEntityReading(kw("850", "W"), { locale: "en" })).toBe("850 W");
    expect(formatEntityReading(kw("3200", "W"), { locale: "en" })).toBe("3.2 kW");
    expect(formatEntityReading(temp, { locale: "de" })).toBe("21,5°C");
    expect(
      formatEntityReading(
        readEntity({ state: "64", attributes: { unit_of_measurement: "%" } }),
        { locale: "en" },
      ),
    ).toBe("64%");
  });
  test("missing readings are a dash", () => {
    expect(formatEntityReading(readEntity({ state: "unknown" }), { locale: "en" })).toBe("—");
    expect(formatEntityReading(readEntity(undefined), { locale: "en", dash: "-" })).toBe("-");
  });
  test("text is shown as is", () => {
    expect(formatEntityReading(readEntity({ state: "heat" }), { locale: "en" })).toBe("heat");
  });
});

test("digitsFor", () => {
  expect(digitsFor("temperature", "°C")).toBe(1);
  expect(digitsFor("humidity", "%")).toBe(0);
  expect(digitsFor("power", "kW")).toBe(1);
  expect(digitsFor("power", "W")).toBe(0);
  expect(digitsFor("energy", "kWh")).toBe(2);
  expect(digitsFor("monetary", "EUR")).toBe(2);
  expect(digitsFor(null, null)).toBe(1);
});

test("formatEntityReading with no device class: whole numbers whole, others one decimal", () => {
  expect(formatEntityReading(readEntity({ state: "3" }), { locale: "en" })).toBe("3");
  expect(formatEntityReading(readEntity({ state: "3.25" }), { locale: "en" })).toBe("3.3");
});

test("toEnergyReading passes the unit attribute through untouched", () => {
  const r = toEnergyReading({ state: "5", attributes: { unit_of_measurement: "" } });
  expect(r.unit).toBe("");
  expect(r.value).toBe(5);
  expect(toEnergyReading({ state: "5", attributes: {} }).unit).toBeNull();
});
