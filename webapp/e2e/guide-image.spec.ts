import { test, expect } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The migration-aio rig checks that the image the wiki names can be pulled.
 * `latest` comes from a stable release, and the rigs have to be green before
 * that release is tagged: missing it is a note until then, a failure after.
 */

const SCRIPT = join(__dirname, "../../scripts/rigs/migration-aio/guide-image.sh");
const NEW = "ghcr.io/svenger87/tiedenwerk-aio";
const OLD = "ghcr.io/svenger87/kinboard-aio";

/** Run the check against a registry that holds exactly `published`. */
function run(ref: string, published: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "guide-image-"));
  try {
    const docker = join(dir, "docker");
    writeFileSync(docker, `#!/bin/sh\ncase " $PUBLISHED " in *" $3 "*) echo '{}' ;; *) echo 'manifest unknown' >&2; exit 1 ;; esac\n`);
    chmodSync(docker, 0o755);
    const r = spawnSync("bash", [SCRIPT, ref], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, PUBLISHED: published.join(" ") },
    });
    return { status: r.status, out: r.stdout.trim() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("latest that exists passes, under either name", () => {
  expect(run(`${NEW}:latest`, [`${NEW}:latest`]).status).toBe(0);
  expect(run(`${NEW}:latest`, [`${OLD}:latest`])).toEqual({ status: 0, out: `${NEW}:latest, checked as ${OLD}:latest` });
});

test("latest is only a note while no release has published it", () => {
  const r = run(`${NEW}:latest`, [`${NEW}:next`, `${NEW}:1.51.0`, `${NEW}:1.52.0-rc.8`]);
  expect(r.status).toBe(3);
  expect(r.out).toContain("1.52.0 is the first release that publishes it");
});

test("once 1.52.0 is out, a missing latest fails", () => {
  expect(run(`${NEW}:latest`, [`${NEW}:next`, `${NEW}:1.52.0`]).status).toBe(1);
});

test("an unreachable registry or another missing tag is never excused", () => {
  expect(run(`${NEW}:latest`, []).status).toBe(1);
  expect(run(`${NEW}:lates`, [`${NEW}:next`]).status).toBe(1);
});
