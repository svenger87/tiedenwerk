import { test, expect } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";

/**
 * What the build and the updater take from elsewhere is named exactly: every
 * action by commit, the updater's base image and Diun by digest, the webhook
 * archive by checksum. .github/dependabot.yml moves the first three.
 */

const REPO = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(REPO, p), "utf8");
const DOCKERFILE = "webapp/docker/Dockerfile.webhook";

const actionFiles = [
  ...readdirSync(join(REPO, ".github/workflows")).map((f) => `.github/workflows/${f}`),
  ...readdirSync(join(REPO, ".github/actions")).map((d) => `.github/actions/${d}/action.yml`),
].filter((f) => /\.ya?ml$/.test(f));

/** Each `uses:` that is not this repository's own, and not a commit with its version beside it. */
const unpinned = (text: string) =>
  [...text.matchAll(/^\s*(?:- )?uses:\s*(.+)$/gm)]
    .map((m) => m[1].trim())
    .filter((u) => !u.startsWith("./") && !/^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(u));

test("every action is pinned to a commit, with its version in a comment", () => {
  expect(actionFiles.length).toBeGreaterThan(5);
  const found = actionFiles.flatMap((f) => unpinned(read(f)).map((u) => `${f}: ${u}`));
  expect(found).toEqual([]);
  // The check itself: a tag, a branch, and a commit without its version are found.
  const sha = "a".repeat(40);
  expect(unpinned(`  - uses: a/b@v4\n    uses: a/b@stable\n  - uses: a/b@${sha}\n  - uses: a/b/c@${sha} # v1.2.3\n  - uses: ./x\n`)).toHaveLength(3);
});

test("one action, one commit, in every file", () => {
  const refs = new Map<string, Set<string>>();
  for (const f of actionFiles)
    for (const [, repo, ref] of read(f).matchAll(/uses:\s*([\w.-]+\/[\w.-]+)[\w./-]*@(.+)$/gm)) refs.set(repo, (refs.get(repo) ?? new Set()).add(ref));
  expect([...refs].filter(([, r]) => r.size > 1).map(([repo]) => repo)).toEqual([]);
});

test("Dependabot looks after the pins", () => {
  const cfg = yaml.load(read(".github/dependabot.yml")) as { updates: { "package-ecosystem": string; schedule: { interval: string } }[] };
  expect(cfg.updates.map((u) => u["package-ecosystem"]).sort()).toEqual(["docker", "docker-compose", "github-actions"]);
  for (const u of cfg.updates) expect(u.schedule.interval).toBe("monthly");
});

test("the updater's base image and Diun are pinned by version and digest", () => {
  const external = read(DOCKERFILE).split("\n").filter((l) => l.startsWith("FROM ") && !l.startsWith("FROM common "));
  expect(external).toHaveLength(1);
  expect(external[0]).toMatch(/^FROM alpine:\d+\.\d+@sha256:[0-9a-f]{64} AS common$/);
  const diun = (yaml.load(read("webapp/docker/docker-compose.diun.yml")) as { services: Record<string, { image: string }> }).services.diun;
  expect(diun.image).toMatch(/^crazymax\/diun:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
});

test.describe("the webhook binary", () => {
  const webhookStage = read(DOCKERFILE).split(/^FROM common AS webhook$/m)[1] ?? "";

  /** Runs the webhook stage's own download step, with a curl that hands out `archive`. */
  const install = (arch: string, archive: Buffer | null, sums: Record<string, string> = {}) => {
    const dir = mkdtempSync(join(tmpdir(), "webhook-pin-"));
    try {
      mkdirSync(join(dir, "bin"));
      mkdirSync(join(dir, "out"));
      mkdirSync(join(dir, "tmp"));
      if (archive) writeFileSync(join(dir, "archive"), archive);
      writeFileSync(join(dir, "bin/curl"), `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done\ncp "${dir}/archive" "$out"\n`);
      chmodSync(join(dir, "bin/curl"), 0o755);
      const run = webhookStage.match(/^RUN ((?:.*\\\n)*.*)$/m)?.[1] ?? "exit 99";
      const args = Object.fromEntries([...webhookStage.matchAll(/^ARG (\w+)=(.*)$/gm)].map((m) => [m[1], m[2]]));
      const script = run.replaceAll("cd /tmp", `cd "${dir}/tmp"`).replaceAll("/usr/local/bin/", `${dir}/out/`);
      const r = spawnSync("sh", ["-c", script], {
        encoding: "utf8",
        env: { NODE_ENV: "test", ...args, ...sums, TARGETARCH: arch, PATH: `${dir}/bin:${process.env.PATH}` },
      });
      return { status: r.status, installed: existsSync(join(dir, "out/webhook")), out: r.stdout + r.stderr };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  /** An archive laid out as upstream's. */
  const archiveFor = (arch: string) => {
    const dir = mkdtempSync(join(tmpdir(), "webhook-tar-"));
    try {
      mkdirSync(join(dir, `webhook-linux-${arch}`));
      writeFileSync(join(dir, `webhook-linux-${arch}/webhook`), "#!/bin/sh\n");
      return spawnSync("tar", ["-czf", "-", "-C", dir, `webhook-linux-${arch}`]).stdout;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  for (const arch of ["amd64", "arm64"]) {
    test(`${arch}: another archive than the known one is refused, and nothing is installed`, () => {
      const r = install(arch, archiveFor(arch));
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain("webhook.tar.gz: FAILED");
      expect(r.installed).toBe(false);
    });

    test(`${arch}: the archive its checksum names is installed`, () => {
      const archive = archiveFor(arch);
      const r = install(arch, archive, { [`WEBHOOK_SHA256_${arch.toUpperCase()}`]: createHash("sha256").update(archive).digest("hex") });
      expect(r.status, r.out).toBe(0);
      expect(r.installed).toBe(true);
    });
  }

  test("a platform without a checksum stops the build", () => {
    const r = install("riscv64", archiveFor("riscv64"));
    expect(r.status).toBe(1);
    expect(r.installed).toBe(false);
  });

  test("only the webhook image gets it; the updater never starts it", () => {
    const before = read(DOCKERFILE).split(/^FROM common AS webhook$/m)[0];
    expect(before).not.toContain("adnanh/webhook/releases");
  });
});
