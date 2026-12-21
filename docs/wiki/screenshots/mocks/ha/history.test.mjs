import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { generateHistory } from "./history.mjs";

const entities = JSON.parse(readFileSync(new URL("./entities.json", import.meta.url), "utf8"));
const midnight = new Date("2026-12-19T23:00:00Z");
const next = new Date("2026-12-20T23:00:00Z");
const byName = (id) => entities.find((e) => e.entity_id === "sensor." + id);

test("a day of meter readings accumulates once, including in overlapping charts", () => {
  for (const id of ["stromzaehler_bezug_energie", "stromzaehler_einspeisung_energie",
    "batteriespeicher_energie_geladen", "batteriespeicher_energie_entladen"]) {
    const entity = byName(id);
    const series = generateHistory(entity, midnight, next);
    const values = series.map((item) => Number(item.state));
    assert.equal(values.length, 145);
    assert.ok(values.every((x, i) => !i || x >= values[i - 1]));
    assert.ok(Math.abs(values.at(-1) - values[0] - Number(entity.state)) < 0.001);
    assert.deepEqual(generateHistory(entity, midnight, next), series);
    const half = generateHistory(entity, new Date(+midnight + 43200000), next);
    assert.deepEqual(half[0], series[72]);
    assert.deepEqual(half.at(-1), series.at(-1));
    const week = generateHistory(entity, midnight, new Date(+midnight + 7 * 86400000));
    assert.ok(Math.abs(week.at(-1).state - week[0].state - 7 * Number(entity.state)) < 0.001);
  }
});

test("solar yield stays put after sundown and resets at local midnight", () => {
  for (const begin of [midnight, new Date("2026-07-14T22:00:00Z")]) {
    const end = new Date(+begin + 86400000);
    const solar = byName("batteriespeicher_solarertrag_heute");
    const energy = generateHistory(solar, begin, end).map((s) => Number(s.state));
    const power = generateHistory(byName("batteriespeicher_solarleistung"), begin, end);
    assert.equal(energy[36], 0);
    assert.equal(energy[72], Number(solar.state) / 2);
    assert.equal(energy[143], Number(solar.state));
    assert.equal(energy[144], 0);
    assert.equal(Number(power[143].state), 0);
    assert.ok(Number(power[72].state) > 0);
  }
});

test("Berlin's 23 and 25 hour days reset solar yield only at midnight", () => {
  for (const [from, to, hours] of [
    ["2026-03-28T23:00:00Z", "2026-03-29T22:00:00Z", 23],
    ["2026-10-24T22:00:00Z", "2026-10-25T23:00:00Z", 25],
  ]) {
    const start = new Date(from);
    const end = new Date(to);
    const solar = byName("batteriespeicher_solarertrag_heute");
    const energy = generateHistory(solar, start, end).map((s) => Number(s.state));
    assert.equal(energy[0], 0);
    assert.ok(energy.slice(1, -1).every((n, i) => n >= energy[i]));
    assert.equal(energy.at(-2), Number(solar.state));
    assert.equal(energy.at(-1), 0);
    const grid = byName("stromzaehler_bezug_energie");
    const values = generateHistory(grid, start, end);
    const increase = values.at(-1).state - values[0].state;
    assert.ok(Math.abs(increase - Number(grid.state) * hours / 24) <= 0.001);
  }
});

test("short, missing and invalid histories terminate with ordered timestamps", () => {
  const lamp = entities.find((e) => e.entity_id.startsWith("light."));
  const single = generateHistory(lamp, midnight, midnight);
  assert.equal(single.length, 1);
  assert.equal(single[0].state, lamp.state);
  const short = generateHistory(lamp, midnight, new Date(+midnight + 3));
  assert.equal(new Set(short.map((s) => s.last_changed)).size, 4);
  assert.deepEqual(generateHistory(null, midnight, next), []);
  assert.deepEqual(generateHistory(lamp, next, midnight), []);
  assert.deepEqual(generateHistory(lamp, new Date("invalid"), next), []);
});
