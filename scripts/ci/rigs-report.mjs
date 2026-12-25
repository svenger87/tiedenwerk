// What a scheduled run of .github/workflows/rigs.yml leaves behind: one open
// issue labelled `rigs-red` while the weekly rigs are red, none while they are
// green.
//
//   red    opens the issue, or, when it is open already, rewrites it for this
//          run and says so in a comment (an edit alone notifies nobody);
//   green  closes it, with a link to the run.
//
// Anything but `success` counts as red, a job that was cancelled, skipped or
// timed out included: none of those tested anything. A rerun of an older run
// never overwrites what a newer one reported.
//
//   node scripts/ci/rigs-report.mjs --run <run id> [--ignore <job name>] [--dry-run] [--repo owner/name]
//
// Every GitHub call goes through `gh` (GH_TOKEN in CI). --dry-run reads
// everything and prints what it would write, without writing.
//
// Tested by webapp/e2e/rigs-report.spec.ts.

import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const LABEL = "rigs-red";
export const TITLE = "The weekly rigs are red";

/** The issue remembers the run it describes and the day the red streak began. */
export function marker({ run, since }) {
  return `<!-- rigs-report run=${run} since=${since} -->`;
}

export function readMarker(body) {
  const m = /<!-- rigs-report run=(\d+) since=(\d{4}-\d{2}-\d{2}) -->/.exec(String(body ?? ""));
  return m ? { run: Number(m[1]), since: m[2] } : null;
}

/** The jobs that did not succeed; `ignore` is the reporting job itself, still running. */
export function redJobs(jobs, ignore) {
  const rigs = jobs.filter((j) => j.name !== ignore);
  if (rigs.length === 0) throw new Error("the run has no jobs to report on");
  return rigs.filter((j) => j.conclusion !== "success");
}

/** Whether this run may write: not when the issue already describes a newer one. */
export function isStale(run, issue) {
  const known = readMarker(issue?.body);
  return known !== null && known.run > run;
}

export function renderBody({ run, runUrl, sha, date, since, red, repo }) {
  return [
    marker({ run, since }),
    "",
    `The scheduled run of ${date} failed: ${runUrl} (commit ${sha.slice(0, 7)}). Red since ${since}.`,
    "",
    ...red.map((j) => `- [${j.name}](${j.html_url}): ${j.conclusion ?? "no result"}`),
    "",
    "A rig that fails tested nothing after the point where it stopped, so look at each one, even when the cause turns out to be the runner. Run one again with:",
    "",
    "```bash",
    `gh workflow run rigs.yml --repo ${repo} -f rig=<name>`,
    "```",
    "",
    "Written by `.github/workflows/rigs.yml`, which closes this issue after the next scheduled run that is green.",
  ].join("\n");
}

function gh(args, opts = {}) {
  return execFileSync("gh", args, { encoding: "utf8", stdio: ["pipe", "pipe", "inherit"], maxBuffer: 64 << 20, ...opts });
}

function report({ run, ignore, dryRun, repo }) {
  const info = JSON.parse(gh(["api", `repos/${repo}/actions/runs/${run}`]));
  // One JSON object per line, whatever the number of pages. The latest attempt
  // of each job, so a rerun of the failed ones reports on all of them.
  const jobs = gh(["api", "--paginate", `repos/${repo}/actions/runs/${run}/jobs?filter=latest&per_page=100`, "--jq", ".jobs[] | {name, conclusion, html_url} | tojson"])
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const red = redJobs(jobs, ignore);
  const open = JSON.parse(gh(["issue", "list", "--repo", repo, "--label", LABEL, "--state", "open", "--limit", "10", "--json", "number,body"]));
  const issue = open[0] ?? null;
  console.log(red.length ? `Red: ${red.map((j) => j.name).join(", ")}` : "Every rig is green.");

  if (isStale(run, issue)) {
    console.log(`#${issue.number} already describes a newer run; left alone.`);
    return;
  }
  const write = (what, args, input) => {
    console.log(`${dryRun ? "Would" : "Going to"} ${what}${input ? `:\n\n${input}\n` : ""}`);
    if (!dryRun) console.log(gh(args, input ? { input } : {}).trim());
  };

  if (red.length === 0) {
    if (issue) write(`close #${issue.number}`, ["issue", "close", String(issue.number), "--repo", repo, "--reason", "completed", "--comment", `Every rig passed: ${info.html_url}`]);
    return;
  }
  const date = info.created_at.slice(0, 10);
  const known = readMarker(issue?.body);
  const body = renderBody({ run, runUrl: info.html_url, sha: info.head_sha, date, since: known?.since ?? date, red, repo });
  if (issue) {
    write(`update #${issue.number}`, ["issue", "edit", String(issue.number), "--repo", repo, "--body-file", "-"], body);
    // Not again for a rerun of the run it already describes.
    if (known?.run !== run) write(`comment on #${issue.number}`, ["issue", "comment", String(issue.number), "--repo", repo, "--body-file", "-"], `Still red on ${date}: ${red.map((j) => j.name).join(", ")}. ${info.html_url}`);
    return;
  }
  if (!dryRun) gh(["label", "create", LABEL, "--repo", repo, "--force", "--color", "B60205", "--description", "The weekly rigs failed (rigs.yml)"]);
  write("open an issue", ["issue", "create", "--repo", repo, "--title", TITLE, "--label", LABEL, "--body-file", "-"], body);
}

function parseArgs(argv) {
  const out = { run: null, ignore: null, dryRun: false, repo: process.env.GITHUB_REPOSITORY ?? null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--run") out.run = Number(argv[++i]);
    else if (a === "--ignore") out.ignore = argv[++i];
    else if (a === "--repo") out.repo = argv[++i];
    else if (a === "--dry-run") out.dryRun = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!Number.isSafeInteger(out.run) || out.run <= 0 || !out.repo) throw new Error("usage: rigs-report.mjs --run <run id> [--ignore <job name>] [--dry-run] [--repo owner/name]");
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    report(parseArgs(process.argv.slice(2)));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
