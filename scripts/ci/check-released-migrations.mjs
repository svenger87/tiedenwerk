// Released-migrations check.
//
// migrate.sh records each file's checksum. When a file that has already run
// somewhere changes, it runs again there, and so does every file after it. So
// a typo fixed in an old migration would, on every household's next update,
// re-run a hundred files. A migration that is in a release is therefore final:
// not edited, renamed or removed. A correction is a new file.
//
// Compared are the newest release and the newest stable release (a household
// on the release-candidate channel has already run the candidate's files),
// read from the v* tags in the repository. Files added since are free to
// change until they are in a release.
//
// A hotfix/X.Y.Z branch starts from an older release (RELEASE.md), so it lacks
// what a newer candidate added. It is compared only with releases up to X.Y.Z.
//
// Run: node scripts/ci/check-released-migrations.mjs   (from anywhere in the repo)
//      [--repo <git checkout>]
// The tags have to be there: git fetch --tags.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const i = process.argv.indexOf("--repo");
const repo = i > 0 ? resolve(process.argv[i + 1]) : resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DIR = "webapp/docker/migrations";
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });

const compare = (a, b) => {
  const k = a.findIndex((v, n) => v !== b[n]);
  return k < 0 ? 0 : a[k] - b[k];
};

/** The version a hotfix branch is for; null on any other branch. */
const hotfix = /^hotfix\/(\d+)\.(\d+)\.(\d+)$/.exec(git("branch", "--show-current").trim());
const limit = hotfix && [+hotfix[1], +hotfix[2], +hotfix[3], Infinity];

/** Newest first; a release candidate sorts before the release it became. */
const releases = git("tag", "--list", "v*")
  .split("\n")
  .map((tag) => ({ tag, m: /^v(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/.exec(tag) }))
  .filter((r) => r.m)
  .map(({ tag, m }) => ({ tag, stable: m[4] === undefined, key: [+m[1], +m[2], +m[3], m[4] === undefined ? Infinity : +m[4]] }))
  .filter((r) => !limit || compare(r.key, limit) <= 0)
  .sort((a, b) => compare(b.key, a.key));
if (releases.length === 0) {
  console.error("No release tag (v1.2.3) in this checkout, so there is nothing to compare with. Run: git fetch --tags");
  process.exit(1);
}
const compared = [...new Set([releases[0].tag, releases.find((r) => r.stable)?.tag].filter(Boolean))];

const problems = new Map();
let files = 0;
for (const tag of compared) {
  // "100644 blob <sha>\t<path>"
  const released = git("ls-tree", tag, `${DIR}/`).split("\n").filter((l) => l.endsWith(".sql"));
  files = Math.max(files, released.length);
  for (const line of released) {
    const [meta, path] = line.split("\t");
    if (problems.has(path)) continue;
    if (!existsSync(join(repo, path))) problems.set(path, `is in ${tag}, but missing here`);
    else if (git("hash-object", "--", join(repo, path)).trim() !== meta.split(" ")[2]) problems.set(path, `differs from ${tag}`);
  }
}

if (problems.size) {
  console.error("Released migrations are final. These changed:");
  for (const [path, what] of problems) console.error(`  - ${path} ${what}`);
  console.error("");
  console.error("Every install would run the changed file again, and every migration after it.");
  console.error("Put the file back as it was released and make the correction in a new migration.");
  console.error("(A file that is only missing here may be newer than this branch: update the branch.)");
  process.exit(1);
}
console.log(`Released migrations unchanged: ${files} files compared with ${compared.join(" and ")}.`);
