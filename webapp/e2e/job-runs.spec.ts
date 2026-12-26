import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { overdueJobs, recordJobRun, type JobRun } from "../src/lib/job-runs";
import { JOBS } from "../src/lib/schedule/jobs";

/**
 * What each scheduled job leaves behind (lib/job-runs.ts), and when a job
 * counts as not having succeeded for too long: what /api/health calls
 * degraded and Settings names.
 */

const DB = "http://job-runs-db.invalid";
const realFetch = globalThis.fetch;
const env = { url: process.env.POSTGREST_URL, key: process.env.TIEDENWERK_SERVICE_ROLE_KEY };
let rows: Record<string, unknown>[] = [];
let broken = false;

test.beforeEach(() => {
  rows = [];
  broken = false;
  process.env.POSTGREST_URL = DB;
  process.env.TIEDENWERK_SERVICE_ROLE_KEY ??= "job-runs-key";
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (broken) return new Response(JSON.stringify({ code: "57014", message: "timeout" }), { status: 500 });
    rows.push(JSON.parse(String(init?.body)));
    return new Response(null, { status: 201 });
  }) as typeof fetch;
});
test.afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [k, v] of [["POSTGREST_URL", env.url], ["TIEDENWERK_SERVICE_ROLE_KEY", env.key]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const answer = (body: unknown, status = 200) => async () => Response.json(body, { status });

test("a good run is noted with its time, a bad one keeps the last good time and says why", async () => {
  expect(await (await recordJobRun("sync-ics", answer({ processed: 2, succeeded: 1, failed: 1 }))).json()).toMatchObject({ succeeded: 1 });
  expect(rows[0]).toMatchObject({ job: "sync-ics", last_error: null });
  expect(rows[0].last_ok_at).toBe(rows[0].last_run_at);

  expect((await recordJobRun("purge", answer({ error: "Purge failed" }, 500))).status).toBe(500);
  expect(rows[1]).toEqual({ job: "purge", last_run_at: expect.any(String), last_error: "HTTP 500" });
});

test("an answer of 200 in which nothing worked is a failed run", async () => {
  await recordJobRun("google-sync", answer({ processed: 2, succeeded: 0, failed: 2 }));
  await recordJobRun("sync-bring", answer({ families: 1, synced: 0, failed: 1, skipped: 0 }));
  await recordJobRun("sync-ics", answer({ processed: 0, succeeded: 0, failed: 0 }));
  // Devices a push did not reach say nothing about the job.
  await recordJobRun("process-notifications", answer({ processed: 1, sent: 0, failed: 1 }));
  expect(rows.map((r) => r.last_error)).toEqual(["all 2 failed", "all 1 failed", null, null]);
});

test("a throw is noted without its message, and passed on", async () => {
  await expect(recordJobRun("x", async () => { throw new TypeError("https://user:secret@host/feed.ics"); })).rejects.toThrow("feed.ics");
  expect(rows[0].last_error).toBe("threw TypeError");
});

test("a note that cannot be written does not fail the job", async () => {
  broken = true;
  expect((await recordJobRun("x", answer({ ok: true }))).status).toBe(200);
});

test("every scheduled job's route notes its run under the job's name", () => {
  // Called, not handed over: the source scans (helpers/route-source.ts) follow
  // calls, and secret-writes-pin.spec.ts has to see what a job writes.
  for (const job of JOBS) {
    expect(readFileSync(`src/app/api/cron/${job.route}/route.ts`, "utf8"), job.name).toContain(`return recordJobRun("${job.name}", () => run());`);
  }
});

test.describe("overdueJobs", () => {
  const T = Date.parse("2026-12-05T12:00:00Z");
  const H = 3_600_000;
  const run = (job: string, okHoursAgo: number | null, runHoursAgo = okHoursAgo ?? 0): JobRun => ({
    job,
    last_run_at: new Date(T - runHoursAgo * H).toISOString(),
    last_ok_at: okHoursAgo === null ? null : new Date(T - okHoursAgo * H).toISOString(),
    last_error: okHoursAgo === runHoursAgo ? null : "HTTP 500",
  });
  const longUp = T - 30 * 24 * H;

  test("two missed runs and an hour more", () => {
    expect(overdueJobs([run("google-sync", 1.4, 0)], T, longUp)).toEqual([]);
    expect(overdueJobs([run("google-sync", 1.6, 0)], T, longUp)).toEqual(["google-sync"]);
    // 03:30 daily: last good one on the 3rd, so the 4th and 5th failed.
    expect(overdueJobs([run("purge-recycle-bin", 32.5, 8.5)], T, longUp)).toEqual([]);
    expect(overdueJobs([run("purge-recycle-bin", 56.5, 8.5)], T, longUp)).toEqual(["purge-recycle-bin"]);
  });

  test("a job nobody runs any more is overdue as well", () => {
    expect(overdueJobs([run("sync-caldav", 5)], T, longUp)).toEqual(["sync-caldav"]);
  });

  test("a server that was off for a week gets the time for a first run", () => {
    const week = [run("purge-recycle-bin", 168), run("google-sync", 168)];
    expect(overdueJobs(week, T, T - 0.5 * H)).toEqual([]);
    expect(overdueJobs(week, T, T - 2 * H)).toEqual(["google-sync"]);
  });

  test("a job that has only failed is reported, one without a row is not", () => {
    expect(overdueJobs([run("sync-ics", null)], T, longUp)).toEqual(["sync-ics"]);
    expect(overdueJobs([], T, longUp)).toEqual([]);
  });
});
