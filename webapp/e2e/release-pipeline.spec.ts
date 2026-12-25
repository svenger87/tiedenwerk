import { test, expect } from "@playwright/test";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import yaml from "js-yaml";

/**
 * Three ways the release pipeline quietly did less than it should:
 *
 *  - docker.yml cancelled a running build on main when the next push came, and
 *    decided "docs only, build nothing" by comparing with the previous push. A
 *    docs push right behind a code push therefore cancelled the code commit's
 *    build and built nothing itself: no sha- image for the code commit, and
 *    :main stayed on the commit before.
 *  - The GitHub release was published as soon as the webapp's images were
 *    tagged, before the all-in-one and database images of that tag existed.
 *  - wiki-sync.yml copied pages into the wiki and never removed one, so a
 *    deleted or renamed page stayed published.
 */

const REPO = resolve(__dirname, "../..");
const read = (p: string) => readFileSync(join(REPO, p), "utf8");

type Step = { env?: Record<string, string>; id?: string; name?: string; uses?: string; run?: string; if?: string; with?: Record<string, unknown> };
type Job = { steps?: Step[]; needs?: string | string[]; if?: string; permissions?: Record<string, string> };
type Workflow = { concurrency: { group: string; "cancel-in-progress": string | boolean }; jobs: Record<string, Job> };

/* ------------------------------------------------------------ docker.yml */

test.describe("docker.yml: a code commit always gets its images", () => {
  const wf = yaml.load(read(".github/workflows/docker.yml")) as Workflow;

  test("a run on main is never cancelled by the next push", () => {
    expect(wf.concurrency["cancel-in-progress"]).toBe("${{ github.ref != 'refs/heads/main' }}");
  });

  test("the decision is the script's, and nothing compares with the previous push", () => {
    const run = wf.jobs.changes.steps?.find((s) => s.id === "decide")?.run ?? "";
    expect(run).toContain('scripts/ci/image-build-needed.sh "${{ github.sha }}" >> "$GITHUB_OUTPUT"');
    expect(read(".github/workflows/docker.yml")).not.toContain("github.event.before");
  });

  test("the GitHub release waits for every image of the tag", () => {
    for (const job of ["merge", "updater", "aio-merge", "postgres-merge"]) {
      expect(wf.jobs.release.needs, job).toContain(job);
    }
    expect(wf.jobs.release.if ?? "").not.toMatch(/\b(always|failure|cancelled)\(\)/);
  });
});

/* ---------------------------------------- a tag publishes only a tested commit */

test.describe("docker.yml: a tag is published only from a tested commit", () => {
  const wf = yaml.load(read(".github/workflows/docker.yml")) as Workflow;

  /** The jobs that write an image tag: a manifest list, or a build pushed under tags instead of by digest. */
  const tagWriters = (w: Workflow) =>
    Object.entries(w.jobs)
      // By hand only, never started by a tag.
      .filter(([name]) => name !== "copy-existing")
      .filter(([, job]) =>
        (job.steps ?? []).some(
          (s) =>
            /imagetools create/.test(s.run ?? "") ||
            (s.uses?.startsWith("docker/build-push-action@") && s.with?.push === true && !!s.with?.tags),
        ),
      )
      .map(([name]) => name);

  const ungated = (w: Workflow) =>
    tagWriters(w).filter((n) => {
      const job = w.jobs[n];
      return ![job.needs ?? []].flat().includes("tag-ready") || /\b(always|failure|cancelled)\(\)/.test(job.if ?? "");
    });

  test("every job that writes an image tag waits for tag-ready", () => {
    expect(tagWriters(wf).sort()).toEqual(["aio-merge", "merge", "postgres-merge", "updater", "webhook"]);
    expect(ungated(wf)).toEqual([]);
  });

  test("red: any of them without it, or run regardless, is found", () => {
    for (const name of tagWriters(wf)) {
      const gone = structuredClone(wf);
      gone.jobs[name].needs = [gone.jobs[name].needs ?? []].flat().filter((n) => n !== "tag-ready");
      expect(ungated(gone)).toEqual([name]);
      const always = structuredClone(wf);
      always.jobs[name].if = `always() && ${always.jobs[name].if}`;
      expect(ungated(always)).toEqual([name]);
    }
  });

  test("tag-ready runs on every build, checks only tags, and may read the CI runs", () => {
    const job = wf.jobs["tag-ready"];
    // A skipped job would skip main's publishing with it, so only its steps are conditional.
    expect(job.if).toBe(wf.jobs.build.if);
    expect(job.steps?.every((s) => s.if === "github.ref_type == 'tag'")).toBe(true);
    expect(job.steps?.[0].with?.["fetch-depth"]).toBe(0);
    expect(job.steps?.[1].run).toBe('scripts/ci/tag-ready.sh "$TAG" "$SHA"');
    expect(job.steps?.[1].env).toMatchObject({ TAG: "${{ github.ref_name }}", SHA: "${{ github.sha }}" });
    expect(job.permissions).toEqual({ contents: "read", actions: "read" });
  });

  test("a ref's name is never pasted into a script, and no branch but main names an image tag", () => {
    // The expression is filled in before bash reads the line, so a name with shell characters would run.
    const pasted = Object.values(wf.jobs).flatMap((j) => j.steps ?? []).filter((s) => /github\.(ref_name|head_ref)/.test(s.run ?? ""));
    expect(pasted.map((s) => s.run)).toEqual([]);
    // A run started by hand on a branch called "next" would otherwise move the channel.
    const lists = Object.entries((wf as unknown as { env: Record<string, string> }).env).filter(([k]) => k.endsWith("IMAGE_TAGS"));
    expect(lists.length).toBeGreaterThanOrEqual(3);
    for (const [name, tags] of lists) expect(tags, name).not.toContain("event=branch");
  });

  test("CI runs where a tag may be cut: main, and a hotfix branch", () => {
    const ci = yaml.load(read(".github/workflows/ci.yml")) as { on: { push: { branches: string[] } } };
    expect(ci.on.push.branches).toEqual(["main", "hotfix/**"]);
  });
});

test.describe("tag-ready.sh: on main, and CI passed", () => {
  type Run = { status: string; conclusion: string; url?: string };
  const running: Run = { status: "in_progress", conclusion: "" };
  const passed: Run = { status: "completed", conclusion: "success" };
  const ended = (conclusion: string): Run => ({ status: "completed", conclusion, url: "https://ci.invalid/1" });

  /**
   * Runs the script in a clone whose origin has main, hotfix/1.2.4 and a
   * branch "side". `answers` is what the fake `gh run list` says, call by
   * call, the last one repeated; "down" fails like an unreachable GitHub.
   */
  function check(tag: string, on: "main" | "old-main" | "hotfix/1.2.4" | "side", answers: (Run[] | "down")[], timeout = 20) {
    const dir = mkdtempSync(join(tmpdir(), "tag-ready-"));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
          cwd: dir,
          encoding: "utf8",
        }).trim();
      git("init", "-q", "-b", "main");
      const commit = (branch: string) => {
        git("commit", "-q", "--allow-empty", "-m", branch);
        const sha = git("rev-parse", "HEAD");
        git("update-ref", `refs/remotes/origin/${branch}`, sha);
        return sha;
      };
      const shas: Record<string, string> = { "old-main": commit("main") };
      for (const b of ["side", "hotfix/1.2.4"]) {
        git("checkout", "-q", "-b", b, shas["old-main"]);
        shas[b] = commit(b);
      }
      git("checkout", "-q", "main");
      shas.main = commit("main");

      const bin = join(dir, "bin");
      mkdirSync(bin);
      answers.forEach((a, i) => writeFileSync(join(dir, `answer.${i}`), a === "down" ? "down" : JSON.stringify(a)));
      writeFileSync(
        join(bin, "gh"),
        `#!/usr/bin/env bash
echo "$*" >> "${dir}/calls"
n=$(($(wc -l < "${dir}/calls") - 1)); [ "$n" -lt ${answers.length} ] || n=${answers.length - 1}
[ "$(cat "${dir}/answer.$n")" != down ] || { echo "connection refused" >&2; exit 1; }
cat "${dir}/answer.$n"
`,
        { mode: 0o755 },
      );
      const r = spawnSync(join(REPO, "scripts/ci/tag-ready.sh"), [tag, shas[on]], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, REPO: "owner/repo", TAG_READY_INTERVAL: "0", TAG_READY_TIMEOUT: String(timeout) },
      });
      const calls = existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : [];
      return { status: r.status, out: r.stdout + r.stderr, calls, sha: shas[on] };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("a commit on main with green CI passes, asked for by its own sha", () => {
    const r = check("v1.3.0", "main", [[passed]]);
    expect(r.status, r.out).toBe(0);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toContain(`run list --repo owner/repo --workflow ci.yml --commit ${r.sha} --event push`);
  });

  test("a tag that is no version is refused before anything is asked", () => {
    for (const tag of ["v1.3", "version", "v1.3.0-beta.1", "v1.3.0$(id)", "v1.3.0;id", "v1.3.0-rc.1\n"]) {
      const r = check(tag, "main", [[passed]]);
      expect(r.status, tag).toBe(1);
      expect(r.out, tag).toContain("not a version");
      expect(r.calls, tag).toEqual([]);
    }
    expect(check("v1.3.0-rc.12", "main", [[passed]]).status).toBe(0);
  });

  test("a commit main has moved past still counts as on main", () => {
    expect(check("v1.3.0", "old-main", [[passed]]).status).toBe(0);
  });

  test("a release candidate tagged seconds after its bump waits for CI, also through a hiccup of GitHub's", () => {
    const r = check("v1.3.0-rc.1", "main", [[], [running], "down", [running], [passed]]);
    expect(r.status, r.out).toBe(0);
    expect(r.calls).toHaveLength(5);
  });

  test("CI that failed or was cancelled refuses at once, and says how to go on", () => {
    for (const conclusion of ["failure", "cancelled"]) {
      const r = check("v1.3.0-rc.1", "main", [[ended(conclusion)]]);
      expect(r.status).toBe(1);
      expect(r.calls).toHaveLength(1);
      expect(r.out).toContain(`CI ended as ${conclusion}, https://ci.invalid/1. Nothing is published. Re-run CI`);
    }
  });

  test("CI that never answers is not a pass", () => {
    for (const answer of [[], [running], "down"] as (Run[] | "down")[]) {
      const r = check("v1.3.0", "main", [answer], 0);
      expect(r.status).toBe(1);
      expect(r.out).toContain("Nothing is published");
    }
  });

  test("a commit that is not on main is refused before CI is asked", () => {
    const r = check("v1.3.0", "side", [[passed]]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("neither on main nor on hotfix/1.3.0");
    expect(r.calls).toEqual([]);
  });

  test("a hotfix branch publishes its own version only, and needs green CI too", () => {
    expect(check("v1.2.4", "hotfix/1.2.4", [[passed]]).status).toBe(0);
    expect(check("v1.2.4", "hotfix/1.2.4", [[ended("failure")]]).status).toBe(1);
    expect(check("v1.3.0", "hotfix/1.2.4", [[passed]]).status).toBe(1);
  });
});

test.describe("image-build-needed.sh: docs only, measured from the last commit with images", () => {
  function repo() {
    const dir = mkdtempSync(join(tmpdir(), "build-needed-"));
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
        cwd: dir,
        encoding: "utf8",
      }).trim();
    git("init", "-q", "-b", "main");
    const commit = (file: string, body = String(Math.random())) => {
      mkdirSync(join(dir, file, ".."), { recursive: true });
      writeFileSync(join(dir, file), body);
      git("add", "-A");
      git("commit", "-q", "-m", file);
      return git("rev-parse", "HEAD");
    };
    // The commits whose images "exist": a stub for the registry.
    const builtList = join(dir, "..", `${dir.split("/").pop()}.built`);
    writeFileSync(builtList, "");
    const checker = join(dir, "..", `${dir.split("/").pop()}.check`);
    writeFileSync(checker, `#!/bin/sh\ngrep -qx "$1" "${builtList}"\n`);
    chmodSync(checker, 0o755);
    const markBuilt = (...shas: string[]) => writeFileSync(builtList, shas.join("\n") + "\n");
    const decide = (sha: string, env: Record<string, string> = {}) => {
      const r = spawnSync(join(REPO, "scripts/ci/image-build-needed.sh"), [sha], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, IMAGES_BUILT_CMD: checker, ...env },
      });
      expect(r.status, r.stderr).toBe(0);
      return { out: r.stdout.trim(), why: r.stderr };
    };
    const done = () => {
      rmSync(dir, { recursive: true, force: true });
      rmSync(builtList, { force: true });
      rmSync(checker, { force: true });
    };
    return { commit, markBuilt, decide, done };
  }

  test("a docs push after a built code commit builds nothing", () => {
    const r = repo();
    try {
      r.commit("webapp/a.ts");
      const code = r.commit("webapp/b.ts");
      r.markBuilt(code);
      const docs = r.commit("docs/wiki/Home.md");
      expect(r.decide(docs).out).toBe("build=false");
    } finally { r.done(); }
  });

  test("a docs push after a code commit whose build never finished builds it", () => {
    // The bug: compared with the previous push, this said docs-only.
    const r = repo();
    try {
      const first = r.commit("webapp/a.ts");
      r.markBuilt(first);
      r.commit("webapp/b.ts"); // its run was cancelled: no images
      const docs = r.commit("CHANGELOG.md");
      const d = r.decide(docs);
      expect(d.out).toBe("build=true");
      expect(d.why).toContain("webapp/b.ts");
    } finally { r.done(); }
  });

  test("several docs commits in a row still compare with the last built code commit", () => {
    const r = repo();
    try {
      const code = r.commit("webapp/a.ts");
      r.markBuilt(code);
      r.commit("docs/one.md");
      r.commit("README.md");
      const last = r.commit("LICENSE");
      expect(r.decide(last).out).toBe("build=false");
    } finally { r.done(); }
  });

  test("a code push builds", () => {
    const r = repo();
    try {
      const first = r.commit("webapp/a.ts");
      r.markBuilt(first);
      expect(r.decide(r.commit("webapp/image/announce.mjs")).out).toBe("build=true");
    } finally { r.done(); }
  });

  test("no commit with images (the first run, a rewritten history, the registry down): build", () => {
    const r = repo();
    try {
      r.commit("webapp/a.ts");
      expect(r.decide(r.commit("docs/x.md")).out).toBe("build=true");
      // The very first commit has no parent at all.
      const solo = repo();
      try {
        expect(solo.decide(solo.commit("docs/x.md")).out).toBe("build=true");
      } finally { solo.done(); }
      // A built commit further back than the lookback does not count.
      const deep = repo();
      try {
        const code = deep.commit("webapp/a.ts");
        deep.markBuilt(code);
        deep.commit("docs/1.md");
        const head = deep.commit("docs/2.md");
        expect(deep.decide(head, { IMAGE_BUILD_LOOKBACK: "1" }).out).toBe("build=true");
        expect(deep.decide(head, { IMAGE_BUILD_LOOKBACK: "2" }).out).toBe("build=false");
      } finally { deep.done(); }
    } finally { r.done(); }
  });

  test("the commit itself having images does not make it its own base (a re-run builds)", () => {
    const r = repo();
    try {
      const first = r.commit("webapp/a.ts");
      const second = r.commit("webapp/b.ts");
      r.markBuilt(first, second);
      expect(r.decide(second).out).toBe("build=true");
    } finally { r.done(); }
  });
});

/* ------------------------------------------------------------ wiki */

test.describe("wiki-mirror.sh: the wiki mirrors docs/wiki", () => {
  function setup(pages: string[], wikiPages: string[]) {
    const dir = mkdtempSync(join(tmpdir(), "wiki-mirror-"));
    const src = join(dir, "src");
    const dst = join(dir, "wiki");
    mkdirSync(join(src, "images"), { recursive: true });
    mkdirSync(join(dst, ".git"), { recursive: true });
    mkdirSync(join(dst, "images"), { recursive: true });
    for (const p of pages) writeFileSync(join(src, p), `source ${p}`);
    for (const p of wikiPages) writeFileSync(join(dst, p), `old ${p}`);
    const mirror = (env: Record<string, string> = {}) =>
      spawnSync(join(REPO, "scripts/ci/wiki-mirror.sh"), [src, dst], { encoding: "utf8", env: { ...process.env, ...env } });
    return { src, dst, mirror, done: () => rmSync(dir, { recursive: true, force: true }) };
  }

  test("a deleted or renamed page is removed; the others are published; README is not", () => {
    const t = setup(["Home.md", "_Sidebar.md", "New-Name.md", "README.md"], ["Home.md", "_Sidebar.md", "Old-Name.md", "Gone.md"]);
    try {
      writeFileSync(join(t.src, "images", "a.png"), "png");
      writeFileSync(join(t.dst, "images", "only-in-wiki.png"), "png");
      const r = t.mirror();
      expect(r.status, r.stderr).toBe(0);
      expect(readFileSync(join(t.dst, "Home.md"), "utf8")).toBe("source Home.md");
      expect(existsSync(join(t.dst, "New-Name.md"))).toBe(true);
      expect(existsSync(join(t.dst, "Old-Name.md"))).toBe(false);
      expect(existsSync(join(t.dst, "Gone.md"))).toBe(false);
      expect(existsSync(join(t.dst, "README.md"))).toBe(false);
      expect(existsSync(join(t.dst, "images", "a.png"))).toBe(true);
      // Pictures are never pruned.
      expect(existsSync(join(t.dst, "images", "only-in-wiki.png"))).toBe(true);
      expect(existsSync(join(t.dst, ".git"))).toBe(true);
    } finally { t.done(); }
  });

  test("an empty source (no Home.md) changes nothing", () => {
    const t = setup([], ["Home.md", "A.md", "B.md"]);
    try {
      const r = t.mirror();
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("no Home.md");
      for (const p of ["Home.md", "A.md", "B.md"]) expect(existsSync(join(t.dst, p))).toBe(true);
    } finally { t.done(); }
  });

  test("a sync that would remove more than half the pages changes nothing, unless allowed", () => {
    const t = setup(["Home.md"], ["Home.md", "A.md", "B.md", "C.md"]);
    try {
      const r = t.mirror();
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("would remove 3 of the wiki's 4 pages");
      expect(existsSync(join(t.dst, "A.md"))).toBe(true);
      expect(readFileSync(join(t.dst, "Home.md"), "utf8")).toBe("old Home.md");
      expect(t.mirror({ WIKI_ALLOW_MASS_REMOVAL: "1" }).status).toBe(0);
      expect(existsSync(join(t.dst, "A.md"))).toBe(false);
    } finally { t.done(); }
  });

  test("not a clone: refused", () => {
    const t = setup(["Home.md"], []);
    try {
      rmSync(join(t.dst, ".git"), { recursive: true });
      expect(t.mirror().status).not.toBe(0);
    } finally { t.done(); }
  });

  test("the workflow runs it, and stages removals", () => {
    const wf = yaml.load(read(".github/workflows/wiki-sync.yml")) as Workflow;
    const steps = wf.jobs.publish.steps ?? [];
    expect(steps.find((s) => s.name === "Sync")?.run?.trim()).toBe("scripts/ci/wiki-mirror.sh docs/wiki wiki");
    expect(steps.find((s) => s.name === "Commit + push")?.run).toContain("git add -A");
  });
});
