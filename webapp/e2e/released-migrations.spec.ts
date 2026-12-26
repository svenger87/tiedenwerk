import { test, expect } from "@playwright/test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * scripts/ci/check-released-migrations.mjs: a migration that is in a release
 * is not edited, renamed or removed, because every install would run it, and
 * every file after it, again. Run as CI does, on a throwaway repository with
 * a stable release and a release candidate after it.
 */

const SCRIPT = resolve(__dirname, "../../scripts/ci/check-released-migrations.mjs");
let repo: string;
const file = (name: string) => join(repo, "webapp/docker/migrations", name);
const git = (...args: string[]) =>
  execFileSync("git", ["-C", repo, "-c", "user.name=spec", "-c", "user.email=spec@localhost", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { stdio: "pipe" });
const commit = (tag?: string) => {
  git("add", "-A");
  git("commit", "-qm", "state");
  if (tag) git("tag", tag);
};
const check = () => {
  const r = spawnSync(process.execPath, [SCRIPT, "--repo", repo], { encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
};

test.beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "released-migrations-"));
  git("init", "-q");
  mkdirSync(file(""), { recursive: true });
  writeFileSync(file("001_base.sql"), "SELECT 1;\n");
  commit("v1.9.0");
  writeFileSync(file("002_more.sql"), "SELECT 2;\n");
  commit("v1.10.0-rc.2");
});
test.afterEach(() => rmSync(repo, { recursive: true, force: true }));

test("new files pass, and may still change before a release has them", () => {
  writeFileSync(file("003_new.sql"), "SELECT 3;\n");
  commit();
  writeFileSync(file("003_new.sql"), "SELECT 33;\n");
  expect(check()).toEqual({ code: 0, out: "Released migrations unchanged: 2 files compared with v1.10.0-rc.2 and v1.9.0.\n" });
});

test("an edited file fails, from a stable release and from a candidate", () => {
  writeFileSync(file("001_base.sql"), "SELECT 1; -- typo\n");
  writeFileSync(file("002_more.sql"), "SELECT 2; -- typo\n");
  const r = check();
  expect(r.code).toBe(1);
  expect(r.out).toContain("001_base.sql differs from v1.10.0-rc.2");
  expect(r.out).toContain("002_more.sql differs from v1.10.0-rc.2");
});

test("a renamed or removed file fails", () => {
  renameSync(file("001_base.sql"), file("001_basis.sql"));
  const r = check();
  expect(r.code).toBe(1);
  expect(r.out).toContain("001_base.sql is in v1.10.0-rc.2, but missing here");
});

test("a stable release counts as newer than its candidates", () => {
  writeFileSync(file("003_new.sql"), "SELECT 3;\n");
  commit("v1.10.0");
  expect(check().out).toBe("Released migrations unchanged: 3 files compared with v1.10.0.\n");
});

test("a hotfix branch is not held to releases newer than its own version", () => {
  git("checkout", "-q", "-b", "hotfix/1.9.1", "v1.9.0");
  writeFileSync(file("003_fix.sql"), "SELECT 3;\n");
  commit();
  // 002 is only in the candidate of the next version, which this branch doesn't have.
  expect(check()).toEqual({ code: 0, out: "Released migrations unchanged: 1 files compared with v1.9.0.\n" });
  // Its own line still counts.
  writeFileSync(file("001_base.sql"), "SELECT 1; -- typo\n");
  const r = check();
  expect(r.code).toBe(1);
  expect(r.out).toContain("001_base.sql differs from v1.9.0");
});

test("a branch that is not a hotfix has to have the newest candidate's files", () => {
  git("checkout", "-q", "-b", "fix/something", "v1.9.0");
  const r = check();
  expect(r.code).toBe(1);
  expect(r.out).toContain("002_more.sql is in v1.10.0-rc.2, but missing here");
});

test("a checkout without release tags fails instead of comparing nothing", () => {
  git("tag", "-d", "v1.9.0", "v1.10.0-rc.2");
  const r = check();
  expect(r.code).toBe(1);
  expect(r.out).toContain("No release tag");
});
