import { test, expect } from "@playwright/test";
import {
  collectStatistics,
  fetchStatisticsDuringPeriod,
  parseUnits,
  type StatisticsBucket,
} from "../src/lib/ha/statistics-ws";
import { HaStatisticsError } from "../src/lib/home/ha-statistics";
import { bucketStarts, customPowerLines, energyChartLines, shapeSeries } from "../src/plugins/energy/series";

const BASE = new URL("http://ha.local:8123");
const LABELS = { solar: "S", gridImport: "GI", gridExport: "GE", batteryIn: "BI", batteryOut: "BO" };

test.describe("statistics over the socket", () => {
  test("the command asks for day buckets of change in kWh", async () => {
    const sent: Record<string, unknown>[] = [];
    const out = await fetchStatisticsDuringPeriod({
      base: BASE, token: "t", ids: ["sensor.a"], start: "2026-12-07T00:00:00.000Z",
      period: "day", types: ["change"], units: { energy: "kWh" },
      command: (async (_b: string, _t: string, msg: Record<string, unknown>) => {
        sent.push(msg);
        return { "sensor.a": [{ start: 1000, end: 2000, change: 1.5 }], "sensor.other": [] };
      }) as never,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: "recorder/statistics_during_period",
      statistic_ids: ["sensor.a"], period: "day", types: ["change"], units: { energy: "kWh" },
    });
    expect(Object.keys(out)).toEqual(["sensor.a"]);
  });

  test("a socket failure is a HaStatisticsError", async () => {
    await expect(fetchStatisticsDuringPeriod({
      base: BASE, token: "t", ids: ["a"], start: "x", period: "day", types: ["change"],
      command: (async () => { throw new Error("boom"); }) as never,
    })).rejects.toBeInstanceOf(HaStatisticsError);
  });

  test("units=energy:kWh parses, rubbish does not", () => {
    expect(parseUnits("energy:kWh")).toEqual({ energy: "kWh" });
    expect(parseUnits("energy:parsec")).toBeUndefined();
    expect(parseUnits(null)).toBeUndefined();
  });
});

test.describe("route fallback", () => {
  const bucket: StatisticsBucket = { start: 1, end: 2, change: 2 };
  const base = { base: BASE, token: "t", startTime: "2026-12-01T00:00:00.000Z", period: "day", units: { energy: "kWh" as const } };

  test("socket result is used and the fallback is not called", async () => {
    let fb = 0;
    const r = await collectStatistics({
      ...base, ids: ["a", "b"],
      ws: async () => ({ a: [bucket], b: [bucket] }),
      fallback: async () => { fb++; return {}; },
    });
    expect(r.source).toBe("statistics");
    expect(fb).toBe(0);
  });

  test("an id the socket did not return falls back for that id only, in one call", async () => {
    const asked: string[][] = [];
    const r = await collectStatistics({
      ...base, ids: ["a", "b", "c"],
      ws: async () => ({ a: [bucket] }),
      fallback: async (q) => { asked.push([...q.ids]); return { b: [{ start: "s", end: "e", change: 3 }], c: [] }; },
    });
    expect(asked).toEqual([["b", "c"]]);
    expect(r.source).toBe("history");
    expect(r.statistics.a).toEqual([bucket]);
  });

  test("a socket error is one socket call and one fallback call, no retry", async () => {
    let wsCalls = 0, fbCalls = 0;
    const r = await collectStatistics({
      ...base, ids: ["a", "b"],
      ws: async () => { wsCalls++; throw new HaStatisticsError("connection", 0); },
      fallback: async () => { fbCalls++; return { a: [], b: [] }; },
    });
    expect(wsCalls).toBe(1);
    expect(fbCalls).toBe(1);
    expect(r.source).toBe("history");
  });

  test("a failing fallback propagates once", async () => {
    let fbCalls = 0;
    await expect(collectStatistics({
      ...base, ids: ["a"],
      ws: async () => { throw new Error("x"); },
      fallback: async () => { fbCalls++; throw new HaStatisticsError("history", 500); },
    })).rejects.toBeInstanceOf(HaStatisticsError);
    expect(fbCalls).toBe(1);
  });
});

test.describe("bars", () => {
  const now = new Date(2026, 11, 9, 12); // Wed 9 Dec 2026

  test("week is 7 day buckets, year is 12 month buckets", () => {
    expect(bucketStarts("week", now)).toHaveLength(7);
    expect(new Date(bucketStarts("week", now)[0]).getDay()).toBe(1);
    expect(bucketStarts("year", now)).toHaveLength(12);
    expect(bucketStarts("month", now)).toHaveLength(31);
  });

  test("a negative change is 0 in that bucket only", () => {
    const starts = bucketStarts("week", now);
    const series = shapeSeries("week", now, ["a"], {
      a: [
        { start: starts[0], change: 4 },
        { start: starts[1], change: -7 },
        { start: starts[2], change: 3 },
      ],
    });
    expect(series.map((b) => b.byId.a)).toEqual([4, 0, 3, null, null, null, null]);
  });

  test("an id missing from the answer is null throughout", () => {
    const series = shapeSeries("year", now, ["a", "gone"], { a: [{ start: new Date(2026, 2, 1).getTime(), change: 9 }] });
    expect(series[2].byId).toEqual({ a: 9, gone: null });
    expect(series).toHaveLength(12);
  });
});

test.describe("chart lines", () => {
  test("energy_chart_entities gives exactly those lines", () => {
    const lines = energyChartLines({ solar_energy_today: "sensor.solar", energy_chart_entities: [{ entity_id: "sensor.x", label: "X", color: "red" }] } as never, LABELS);
    expect(lines.map((l) => l.entityId)).toEqual(["sensor.x"]);
  });
  test("an empty list gives today's lines", () => {
    const lines = energyChartLines({ solar_energy_today: "sensor.solar", grid_import: "sensor.gi", energy_chart_entities: [] } as never, LABELS);
    expect(lines.map((l) => l.entityId)).toEqual(["sensor.solar", "sensor.gi"]);
  });
  test("power overrides are null when empty", () => {
    expect(customPowerLines({ power_chart_entities: [] } as never)).toBeNull();
    expect(customPowerLines({ power_chart_entities: [{ entity_id: "sensor.p", label: "P", color: "c" }] } as never)?.map((l) => l.entityId)).toEqual(["sensor.p"]);
  });
});
