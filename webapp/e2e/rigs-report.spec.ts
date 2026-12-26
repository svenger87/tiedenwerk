import { test, expect } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";

/**
 * The weekly rigs (.github/workflows/rigs.yml) were red for four weeks with
 * nothing in the repository saying so. scripts/ci/rigs-report.mjs keeps one
 * open issue while a scheduled run is red and closes it on the next green one.
 * Run here for real, against a `gh` on PATH that answers from a file and
 * records every write.
 */

const REPO = join(__dirname, "..", "..");
const SCRIPT = join(REPO, "scripts/ci/rigs-report.mjs");

type Job = { name: string; conclusion: string | null };
type Issue = { number: number; body: string };

const FAKE_GH = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(process.env.FAKE_GH_STATE, "utf8"));
const [a, b] = args;
if (a === "api" && args.some((x) => x.includes("/jobs?"))) {
  for (const j of state.jobs) console.log(JSON.stringify({ ...j, html_url: "https://example.invalid/job/" + j.name }));
} else if (a === "api") {
  console.log(JSON.stringify({ html_url: "https://example.invalid/run/" + state.run, head_sha: "abcdef0123456789", created_at: state.date + "T04:47:00Z" }));
} else if (a === "issue" && b === "list") {
  console.log(JSON.stringify(state.issues));
} else {
  const input = args.includes("--body-file") ? fs.readFileSync(0, "utf8") : null;
  fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify({ cmd: a + " " + b, args, input }) + "\\n");
}
`;

function report(state: { run: number; date: string; jobs: Job[]; issues: Issue[] }, extra: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "rigs-report-"));
  try {
    writeFileSync(join(dir, "gh"), FAKE_GH);
    chmodSync(join(dir, "gh"), 0o755);
    writeFileSync(join(dir, "state.json"), JSON.stringify(state));
    const log = join(dir, "log");
    const r = spawnSync(process.execPath, [SCRIPT, "--run", String(state.run), "--ignore", "Report", "--repo", "o/r", ...extra], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_GH_STATE: join(dir, "state.json"), FAKE_GH_LOG: log },
    });
    const writes = existsSync(log)
      ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { cmd: string; args: string[]; input: string | null })
      : [];
    return { status: r.status, out: r.stdout + r.stderr, writes };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const REPORT: Job = { name: "Report", conclusion: null };
const RED: Job[] = [{ name: "select", conclusion: "success" }, { name: "aio", conclusion: "success" }, { name: "adopt", conclusion: "failure" }, REPORT];
const GREEN: Job[] = [{ name: "select", conclusion: "success" }, { name: "aio", conclusion: "success" }, REPORT];
const OPEN: Issue = { number: 7, body: "<!-- rigs-report run=100 since=2026-12-07 -->\n\nold text" };

test.describe("scripts/ci/rigs-report.mjs", () => {
  test("a red run opens one labelled issue naming the red jobs only", () => {
    const r = report({ run: 200, date: "2026-12-21", jobs: RED, issues: [] });
    expect(r.status, r.out).toBe(0);
    expect(r.writes.map((w) => w.cmd)).toEqual(["label create", "issue create"]);
    const { args, input } = r.writes[1];
    expect(args[args.indexOf("--label") + 1]).toBe("rigs-red");
    expect(input).toContain("<!-- rigs-report run=200 since=2026-12-21 -->");
    expect(input).toContain("- [adopt](https://example.invalid/job/adopt): failure");
    expect(input).not.toContain("[aio]");
    expect(input).not.toContain("[Report]");
  });

  test("the next red run updates it, keeps the start of the streak and comments once", () => {
    const r = report({ run: 200, date: "2026-12-14", jobs: RED, issues: [OPEN] });
    expect(r.writes.map((w) => w.cmd)).toEqual(["issue edit", "issue comment"]);
    expect(r.writes.every((w) => w.args[2] === "7")).toBe(true);
    expect(r.writes[0].input).toContain("<!-- rigs-report run=200 since=2026-12-07 -->");
    expect(r.writes[1].input).toContain("adopt");
    // The same run again (its failed jobs rerun, still red): no second comment.
    const again = report({ run: 100, date: "2026-12-07", jobs: RED, issues: [OPEN] });
    expect(again.writes.map((w) => w.cmd)).toEqual(["issue edit"]);
  });

  test("a green run closes the open issue, and does nothing without one", () => {
    const r = report({ run: 200, date: "2026-12-14", jobs: GREEN, issues: [OPEN] });
    expect(r.writes.map((w) => w.cmd)).toEqual(["issue close"]);
    expect(r.writes[0].args).toContain("7");
    expect(report({ run: 200, date: "2026-12-14", jobs: GREEN, issues: [] }).writes).toEqual([]);
  });

  test("a job that tested nothing is red, not green", () => {
    for (const conclusion of ["cancelled", "skipped", "timed_out", null]) {
      const r = report({ run: 200, date: "2026-12-14", jobs: [...GREEN, { name: "upgrade", conclusion }], issues: [OPEN] });
      expect(r.writes.map((w) => w.cmd), String(conclusion)).toEqual(["issue edit", "issue comment"]);
    }
    const none = report({ run: 200, date: "2026-12-14", jobs: [REPORT], issues: [OPEN] });
    expect(none.status).toBe(1);
    expect(none.writes).toEqual([]);
  });

  test("a rerun of an older run leaves a newer run's report alone", () => {
    for (const jobs of [GREEN, RED]) expect(report({ run: 99, date: "2026-11-30", jobs, issues: [OPEN] }).writes).toEqual([]);
  });

  test("--dry-run writes nothing", () => {
    for (const [jobs, issues] of [[RED, []], [RED, [OPEN]], [GREEN, [OPEN]]] as [Job[], Issue[]][]) {
      const r = report({ run: 200, date: "2026-12-14", jobs, issues }, ["--dry-run"]);
      expect(r.status, r.out).toBe(0);
      expect(r.out).toContain("Would ");
      expect(r.writes).toEqual([]);
    }
  });
});

test.describe("rigs.yml", () => {
  type Step = { uses?: string; run?: string; with?: Record<string, unknown> };
  type JobDef = { name?: string; if?: string; needs?: string[]; permissions?: Record<string, string>; "runs-on": string; steps: Step[] };
  const wf = yaml.load(readFileSync(join(REPO, ".github/workflows/rigs.yml"), "utf8")) as { permissions: Record<string, string>; jobs: Record<string, JobDef> };

  test("only the report job may write, only issues, and only on schedule", () => {
    expect(wf.permissions).toEqual({ contents: "read" });
    const { report: job, ...rest } = wf.jobs;
    for (const other of Object.values(rest)) expect(other.permissions).toBeUndefined();
    expect(job.permissions).toEqual({ contents: "read", actions: "read", issues: "write" });
    expect(job.if).toBe("always() && github.event_name == 'schedule'");
    expect(job.needs).toEqual(Object.keys(rest));
    for (const s of job.steps) if (s.run) expect(s.run).not.toMatch(/\$\{\{/);
    expect(job.steps.at(-1)!.run).toContain(`--ignore ${job.name} `);
  });

  test("the rigs run on a fixed Ubuntu, the one the browser tests use", () => {
    const e2e = yaml.load(readFileSync(join(REPO, ".github/workflows/e2e.yml"), "utf8")) as { jobs: Record<string, JobDef> };
    const browsers = Object.values(e2e.jobs).find((j) => j.steps.some((s) => s.with?.browsers))!;
    expect(wf.jobs.rig["runs-on"]).not.toContain("latest");
    expect(wf.jobs.rig["runs-on"]).toContain(`'${browsers["runs-on"]}'`);
  });
});
