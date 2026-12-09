import { test, expect } from "@playwright/test";
import { NextRequest, NextResponse } from "next/server";
import { GET as routeGet } from "../src/app/api/homeassistant/statistics/route";
import { MAX_STATISTIC_IDS, statisticsHandler, type StatisticsDeps } from "../src/lib/ha/statistics-handler";
import { bucketedGrowth, fetchBucketedHistory } from "../src/lib/ha/statistics-history";
import {
  collectStatistics,
  fetchStatisticsDuringPeriod,
  parseUnits,
  type StatisticsBucket,
} from "../src/lib/ha/statistics-ws";
import { HaStatisticsError } from "../src/lib/home/ha-statistics";
import { bucketStarts, customPowerLines, dayStartIso, energyChartLines, planSeries, SERIES_MAX_IDS, shapeSeries } from "../src/plugins/energy/series";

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

test.describe("series fallback", () => {
  const bucket: StatisticsBucket = { start: 1, end: 2, change: 2 };
  const base = { base: BASE, token: "t", startTime: "2026-12-07T00:00:00.000Z", period: "day", units: { energy: "kWh" as const } };
  const hist = (ids: string[]) => Object.fromEntries(ids.map((i) => [i, [{ start: 1, end: 2, change: 1 }]]));

  test("socket result is used and history is not called", async () => {
    let fb = 0;
    const r = await collectStatistics({
      ...base, ids: ["a", "b"],
      ws: async () => ({ a: [bucket], b: [bucket] }),
      history: async () => { fb++; return {}; },
    });
    expect(r.source).toBe("statistics");
    expect(r.missing).toEqual([]);
    expect(fb).toBe(0);
  });

  test("an id the socket did not return is bucketed from history for that id only, in one call", async () => {
    const asked: string[][] = [];
    const r = await collectStatistics({
      ...base, ids: ["a", "b", "c"],
      ws: async () => ({ a: [bucket] }),
      history: async (q) => { asked.push([...q.ids]); return hist(["b"]); },
    });
    expect(asked).toEqual([["b", "c"]]);
    expect(r.source).toBe("history");
    expect(r.missing).toEqual(["c"]);
    expect(r.statistics.a).toEqual([bucket]);
  });

  test("a socket error is one socket call and one history call, no retry", async () => {
    let wsCalls = 0, fbCalls = 0;
    const r = await collectStatistics({
      ...base, ids: ["a", "b"],
      ws: async () => { wsCalls++; throw new HaStatisticsError("connection", 0); },
      history: async (q) => { fbCalls++; return hist([...q.ids]); },
    });
    expect([wsCalls, fbCalls]).toEqual([1, 1]);
    expect(r.source).toBe("history");
  });

  test("a failing history call propagates once", async () => {
    let fbCalls = 0;
    await expect(collectStatistics({
      ...base, ids: ["a"],
      ws: async () => { throw new Error("x"); },
      history: async () => { fbCalls++; throw new HaStatisticsError("history", 500); },
    })).rejects.toBeInstanceOf(HaStatisticsError);
    expect(fbCalls).toBe(1);
  });

  test("a year (period=month) with a socket miss makes 0 history calls and returns the id as missing", async () => {
    let fb = 0;
    const r = await collectStatistics({
      ...base, period: "month", ids: ["a", "b"],
      ws: async () => ({ a: [bucket] }),
      history: async () => { fb++; return {}; },
    });
    expect(fb).toBe(0);
    expect(r.missing).toEqual(["b"]);
    expect(r.statistics.b).toBeUndefined();
  });

  test("a year whose socket threw is an error, not missing statistics", async () => {
    let fb = 0;
    await expect(collectStatistics({
      ...base, period: "month", ids: ["a"],
      ws: async () => { throw new Error("socket down"); },
      history: async () => { fb++; return {}; },
    })).rejects.toMatchObject({ stage: "connection" });
    expect(fb).toBe(0);
  });
});

test.describe("per-day history", () => {
  const DAY = 86_400_000;
  const t0 = Date.UTC(2026, 11, 7);
  const mk = (id: string, unit: string, rows: Array<[number, string]>) => [
    rows.map(([t, state], i) => i === 0
      ? { entity_id: id, state, attributes: { unit_of_measurement: unit }, last_changed: new Date(t).toISOString() }
      : { state, last_changed: new Date(t).toISOString() }),
  ];
  const fakeFetch = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
  const run = (body: unknown) => fetchBucketedHistory({
    base: BASE, token: "t", ids: ["sensor.a"], startTime: new Date(t0).toISOString(),
    endTime: new Date(t0 + 3 * DAY).toISOString(), edges: [t0, t0 + DAY, t0 + 2 * DAY], fetch: fakeFetch(body),
  });

  test("a counter spread over 3 days gives 3 day bars, not one", async () => {
    // Each step straddles a midnight by a second: split there, not credited whole to the later day.
    const out = await run(mk("sensor.a", "kWh", [[t0 - 1000, "100"], [t0 + 1000, "102"], [t0 + DAY + 1000, "105"], [t0 + 2 * DAY + 1000, "106.5"]]));
    const [d0, d1, d2] = out["sensor.a"].map((b) => b.change as number);
    expect(d0).toBeCloseTo(2 + (3 * (DAY - 1000)) / DAY, 9);
    expect(d1).toBeCloseTo((3 * 1000) / DAY + (1.5 * (DAY - 1000)) / DAY, 9);
    expect(d2).toBeCloseTo((1.5 * 1000) / DAY, 9);
    expect(d0 + d1 + d2).toBeCloseTo(6.5, 9);
  });

  test("a negative step is 0 for that day only", () => {
    expect(bucketedGrowth([
      { t: 0, value: 50 }, { t: 10, value: 53 },
      { t: 100, value: 52 }, // a small dip, on the edge: nothing, and the recovery is not spread back before it
      { t: 200, value: 55 },
    ], [0, 100])).toEqual([3, 2]);
  });

  test("growth across midnight is split at the edge in proportion to the time on each side", () => {
    // 20 -> 24 between t=80 and t=120, the edge at 100: half before it, half after.
    expect(bucketedGrowth([{ t: 0, value: 20 }, { t: 80, value: 20 }, { t: 120, value: 24 }], [0, 100])).toEqual([2, 2]);
    // A quarter before the edge, three quarters after; and across two edges the middle bucket gets its share.
    expect(bucketedGrowth([{ t: 0, value: 0 }, { t: 75, value: 10 }, { t: 175, value: 20 }], [0, 100, 200])).toEqual([10 + 2.5, 7.5, 0]);
    expect(bucketedGrowth([{ t: 50, value: 0 }, { t: 250, value: 40 }], [0, 100, 200])).toEqual([10, 20, 10]);
  });

  test("a sample before the first edge is only the reference: its step is not split", () => {
    expect(bucketedGrowth([{ t: -5000, value: 100 }, { t: 10, value: 103 }], [0, 100])).toEqual([3, 0]);
  });

  test("a reset is credited to the day of the sample that shows it", () => {
    expect(bucketedGrowth([{ t: 0, value: 100 }, { t: 90, value: 100 }, { t: 110, value: 2 }], [0, 100])).toEqual([0, 2]);
  });

  test("a small dip does not make the recovery count twice", () => {
    expect(bucketedGrowth([
      { t: 0, value: 53 }, { t: 10, value: 52 }, { t: 20, value: 55 },
    ], [0])).toEqual([2]);
  });

  test("a drop of more than 10% is a reset: the new value is growth, in its own day", () => {
    const g = bucketedGrowth([
      { t: 0, value: 100 }, { t: 10, value: 110 },
      { t: 100, value: 5 }, // reset
      { t: 110, value: 8 },
    ], [0, 100]);
    expect(g).toEqual([10, 8]);
    expect(g.every((x) => x >= 0)).toBe(true);
  });

  test("days with no data are absent, not 0", async () => {
    const DAYS = 7;
    const mon = Date.UTC(2026, 11, 7); // Monday
    const wed = mon + 2 * DAY + 12 * 3_600_000;
    const edges = Array.from({ length: DAYS }, (_, i) => mon + i * DAY);
    const body = mk("sensor.a", "kWh", [[mon + DAY + 1000, "10"], [mon + DAY + 5000, "12"], [wed - 1000, "15"]]);
    const out = await fetchBucketedHistory({
      base: BASE, token: "t", ids: ["sensor.a"], startTime: new Date(mon).toISOString(),
      endTime: new Date(wed).toISOString(), edges, fetch: fakeFetch(body),
    });
    const changes = out["sensor.a"].map((b) => b.change);
    expect(changes).toHaveLength(DAYS);
    expect(changes[0]).toBeNull(); // before the first sample
    expect(changes[1]).not.toBeNull();
    expect(changes[2]).not.toBeNull(); // Wednesday, today
    for (const i of [3, 4, 5, 6]) expect(changes[i]).toBeNull(); // Thursday to Sunday
  });

  test("a Wh counter shows kWh", async () => {
    const out = await run(mk("sensor.a", "Wh", [[t0 - 1000, "1000"], [t0 + 1000, "3500"]]));
    expect(out["sensor.a"][0].change).toBeCloseTo(2.5, 9);
  });
});

test.describe("route handler", () => {
  const FAMILY = "11111111-1111-1111-1111-111111111111";
  const ok = async () => ({ ok: true as const, session: { familyId: FAMILY } as never });
  const denied = async () => ({ ok: false as const, response: NextResponse.json({ error: "not authenticated" }, { status: 401 }) });
  const url = (q: string) => new NextRequest(`http://localhost/api/homeassistant/statistics?family_id=${FAMILY}&start_time=2026-12-07T00:00:00.000Z&${q}`);
  const mkDeps = (over: Partial<StatisticsDeps> = {}) => {
    const calls = { socket: [] as Record<string, unknown>[], rest: 0 };
    const deps: StatisticsDeps = {
      requireSession: ok as never,
      getSettings: async () => ({ url: "http://ha.local:8123", access_token: "tok" }) as never,
      collect: (async (r: { units?: unknown; ids: string[] }) => {
        calls.socket.push({ units: r.units });
        return { statistics: {}, source: "statistics", missing: [] };
      }) as never,
      fetchStatistics: (async () => { calls.rest++; return {}; }) as never,
      ...over,
    };
    return { deps, calls };
  };

  test("units=energy:kWh reaches the socket request and the answer carries source", async () => {
    const { deps, calls } = mkDeps();
    const res = await statisticsHandler(url("statistic_ids=sensor.a&period=day&source=statistics&units=energy:kWh"), deps);
    expect(res.status).toBe(200);
    expect(calls.socket).toEqual([{ units: { energy: "kWh" } }]);
    const body = await res.json();
    expect(body.source).toBe("statistics");
    expect(body.missing).toEqual([]);
  });

  test("units reach the real socket command through collectStatistics", async () => {
    const sent: Record<string, unknown>[] = [];
    const { deps } = mkDeps({
      collect: ((r: never) => collectStatistics({
        ...(r as object),
        ws: (q: Parameters<typeof fetchStatisticsDuringPeriod>[0]) => fetchStatisticsDuringPeriod({ ...q, command: (async (_b: string, _t: string, m: Record<string, unknown>) => { sent.push(m); return { "sensor.a": [{ start: 1, end: 2, change: 1 }] }; }) as never }),
      } as never)) as never,
    });
    const res = await statisticsHandler(url("statistic_ids=sensor.a&period=day&source=statistics&units=energy:kWh"), deps);
    expect(sent[0]).toMatchObject({ units: { energy: "kWh" }, period: "day", types: ["change"] });
    expect((await res.json()).source).toBe("statistics");
  });

  test("a year whose socket threw is the route's error status with 0 history calls; a socket without the id is missing", async () => {
    let hist = 0;
    const history = (async () => { hist++; return {}; }) as never;
    const mk2 = (ws: never) => mkDeps({ collect: ((r: never) => collectStatistics({ ...(r as object), ws, history } as never)) as never }).deps;
    const down = await statisticsHandler(url("statistic_ids=sensor.a&period=month&source=statistics"), mk2((async () => { throw new Error("down"); }) as never));
    expect(down.status).toBe(500);
    expect(hist).toBe(0);
    const empty = await statisticsHandler(url("statistic_ids=sensor.a&period=month&source=statistics"), mk2((async () => ({})) as never));
    expect(empty.status).toBe(200);
    expect((await empty.json()).missing).toEqual(["sensor.a"]);
    expect(hist).toBe(0);
  });

  test("an unauthenticated request is refused, by the stub and by the real route", async () => {
    const { deps, calls } = mkDeps({ requireSession: denied as never });
    const res = await statisticsHandler(url("statistic_ids=sensor.a&period=day&source=statistics"), deps);
    expect(res.status).toBe(401);
    expect(calls.socket).toHaveLength(0);
    const real = await routeGet(url("statistic_ids=sensor.a&period=day&source=statistics"));
    expect(real.status).toBe(401);
  });

  test("without the opt-in there are 0 socket calls and the old shape plus source: history", async () => {
    const { deps, calls } = mkDeps();
    const res = await statisticsHandler(url("statistic_ids=sensor.a&period=day&units=energy:kWh"), deps);
    expect(calls.socket).toHaveLength(0);
    expect(calls.rest).toBe(1);
    expect(await res.json()).toEqual({ statistics: {}, source: "history" });
  });

  test("statistic_ids are validated and capped", async () => {
    const { deps } = mkDeps();
    expect((await statisticsHandler(url("statistic_ids=../../x&period=day"), deps)).status).toBe(400);
    const many = Array.from({ length: 21 }, (_, i) => `sensor.s${i}`).join(",");
    expect((await statisticsHandler(url(`statistic_ids=${many}&period=day`), deps)).status).toBe(400);
    const twenty = Array.from({ length: 20 }, (_, i) => `sensor.s${i}`).join(",");
    expect((await statisticsHandler(url(`statistic_ids=${twenty}&period=day`), deps)).status).toBe(200);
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

test.describe("bars in the family's time zone", () => {
  // 23:30 UTC on 9 Dec: already Thursday 10 Dec in Berlin, still Wednesday 9 Dec in Los Angeles.
  const now = new Date("2026-12-09T23:30:00.000Z");
  const iso = (ms: number[]) => ms.map((m) => new Date(m).toISOString());

  test("yesterday and today are the family's midnights, whatever zone the screen is in", () => {
    expect(iso(bucketStarts("yesterday", now, "Europe/Berlin"))).toEqual(["2026-12-08T23:00:00.000Z", "2026-12-09T23:00:00.000Z"]);
    expect(iso(bucketStarts("yesterday", now, "America/Los_Angeles"))).toEqual(["2026-12-08T08:00:00.000Z", "2026-12-09T08:00:00.000Z"]);
  });

  test("the week starts on the family's Monday", () => {
    // Thursday 10 Dec in Berlin: the week began Monday 7 Dec 00:00 Berlin; in Los Angeles it is Wednesday 9 Dec, same Monday.
    const berlin = bucketStarts("week", now, "Europe/Berlin");
    expect(berlin).toHaveLength(7);
    expect(new Date(berlin[0]).toISOString()).toBe("2026-12-06T23:00:00.000Z");
    // Sunday 23:30 in Berlin is still that week; half an hour on, it is the next.
    expect(new Date(bucketStarts("week", new Date("2026-12-13T22:30:00.000Z"), "Europe/Berlin")[0]).toISOString()).toBe("2026-12-06T23:00:00.000Z");
    expect(new Date(bucketStarts("week", new Date("2026-12-13T23:30:00.000Z"), "Europe/Berlin")[0]).toISOString()).toBe("2026-12-13T23:00:00.000Z");
  });

  test("a day that has 25 hours is one bucket: Berlin on 25 October 2026", () => {
    const month = bucketStarts("month", new Date("2026-10-25T12:00:00.000Z"), "Europe/Berlin");
    expect(month).toHaveLength(31);
    const [sat, sun, mon] = [24, 25, 26].map((d) => month[d - 1]);
    expect(new Date(sat).toISOString()).toBe("2026-10-23T22:00:00.000Z"); // 24 Oct 00:00 CEST
    expect(new Date(sun).toISOString()).toBe("2026-10-24T22:00:00.000Z"); // 25 Oct 00:00 CEST
    expect(new Date(mon).toISOString()).toBe("2026-10-25T23:00:00.000Z"); // 26 Oct 00:00 CET
    expect((mon - sun) / 3_600_000).toBe(25);
    // And the year's months, summer to winter time.
    const year = bucketStarts("year", new Date("2026-10-25T12:00:00.000Z"), "Europe/Berlin");
    expect(new Date(year[9]).toISOString()).toBe("2026-09-30T22:00:00.000Z");
    expect(new Date(year[10]).toISOString()).toBe("2026-10-31T23:00:00.000Z");
  });

  test("a bucket of Home Assistant's, in the family's day, lands in that day on a screen in another zone", () => {
    const starts = bucketStarts("yesterday", now, "Europe/Berlin");
    const series = shapeSeries("yesterday", now, ["a"], { a: [{ start: starts[0], change: 5 }, { start: starts[1], change: 1 }] }, "Europe/Berlin");
    expect(series.map((b) => b.byId.a)).toEqual([5, 1]);
  });

  test("the day's start is the family's midnight, and the hour a DST change skips is handled", () => {
    expect(dayStartIso("2026-12-10", "Europe/Berlin")).toBe("2026-12-09T23:00:00.000Z");
    expect(dayStartIso("2026-10-25", "Europe/Berlin")).toBe("2026-10-24T22:00:00.000Z");
    expect(dayStartIso("2026-03-29", "Europe/Berlin")).toBe("2026-03-28T23:00:00.000Z");
    // Sao Paulo's old spring change skipped midnight itself: the day starts at 01:00.
    expect(dayStartIso("2018-11-04", "America/Sao_Paulo")).toBe("2018-11-04T03:00:00.000Z");
  });
});

test.describe("one request per period", () => {
  test("counters and lines that fit together share one request, sorted", () => {
    const plan = planSeries(["sensor.a", "sensor.b"], [{ entityId: "sensor.b" }, { entityId: "sensor.c" }]);
    expect(plan.ids).toEqual(["sensor.a", "sensor.b", "sensor.c"]);
    expect(plan.chartIds).toEqual(plan.ids);
    expect(plan.drawn).toEqual([{ entityId: "sensor.b" }, { entityId: "sensor.c" }]);
    expect(plan.leftOut).toBe(0);
  });

  test("counters are not counted against the lines: 20 lines plus 6 counters are two requests, all 20 lines drawn", () => {
    const counters = ["sensor.c1", "sensor.c2", "sensor.c3", "sensor.c4", "sensor.c5", "sensor.c6"];
    const lines = Array.from({ length: 20 }, (_, i) => ({ entityId: `sensor.line${String(i).padStart(2, "0")}` }));
    const plan = planSeries(counters, lines);
    expect(plan.drawn).toHaveLength(20);
    expect(plan.leftOut).toBe(0);
    expect(plan.chartIds).toHaveLength(20);
    expect(plan.ids).toEqual([...counters].sort());
    expect(plan.lines).toHaveLength(20);
  });

  test("more than 20 lines: the first 20 in the bars, the rest counted, Today keeps them all", () => {
    const lines = Array.from({ length: 25 }, (_, i) => ({ entityId: `sensor.line${String(i).padStart(2, "0")}` }));
    const plan = planSeries(["sensor.c1"], lines);
    expect(plan.drawn).toHaveLength(20);
    expect(plan.drawn[0].entityId).toBe("sensor.line00");
    expect(plan.leftOut).toBe(5);
    expect(plan.chartIds).toHaveLength(20);
    expect(plan.lines).toHaveLength(25);
  });

  test("the plan's limit is the route's", () => {
    expect(SERIES_MAX_IDS).toBe(MAX_STATISTIC_IDS);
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
