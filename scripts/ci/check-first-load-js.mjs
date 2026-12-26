#!/usr/bin/env node
// How much JavaScript a page costs before it is usable, read from a finished
// `next build`, against the limits in first-load-limits.json. One static
// import in the layout can put a charting library on every page and nothing
// else says so.
//
//   node scripts/ci/check-first-load-js.mjs [path to .next]   (default webapp/.next)
//
// Sizes are gzipped. A page's first load is the framework's own chunks plus
// what the client-reference manifest lists for the page and the layouts
// around it. Code fetched later (`import()`) is not in it. The largest server
// file is checked too: it is what a route costs the server's memory.
import { appendFileSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const next = resolve(process.argv[2] ?? join(here, "../../webapp/.next"));
const limits = JSON.parse(readFileSync(join(here, "first-load-limits.json"), "utf8"));

const rootFiles = JSON.parse(readFileSync(join(next, "build-manifest.json"), "utf8")).rootMainFiles;

/** The page's chunks per segment: `[project]/src/app/layout`, `…/page`, … */
function entries(route) {
  const file = join(next, "server/app", route, "page_client-reference-manifest.js");
  const source = readFileSync(file, "utf8");
  // globalThis.__RSC_MANIFEST["/route/page"] = {…};
  const json = source.slice(source.indexOf("] = ") + 4).trim().replace(/;$/, "");
  return JSON.parse(json).entryJSFiles;
}

const sizes = new Map();
function gzipped(file) {
  if (!sizes.has(file)) sizes.set(file, gzipSync(readFileSync(join(next, file))).length);
  return sizes.get(file);
}

function firstLoad(files) {
  const all = [...new Set([...rootFiles, ...files])];
  if (all.length <= rootFiles.length) throw new Error("no chunks listed: has the manifest changed its shape?");
  return {
    files: all.length,
    raw: all.reduce((sum, f) => sum + statSync(join(next, f)).size, 0),
    gzip: all.reduce((sum, f) => sum + gzipped(f), 0),
  };
}

function largestServerChunk() {
  const dir = join(next, "server/chunks");
  return Math.max(
    ...readdirSync(dir, { recursive: true })
      .filter((f) => f.endsWith(".js"))
      .map((f) => statSync(join(dir, f)).size),
  );
}

const kb = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;
const rows = [];
let failed = false;
function check(name, bytes, limitKb, detail = "") {
  const over = bytes > limitKb * 1000;
  failed ||= over;
  rows.push(`| ${name} | ${kb(bytes)} | ${limitKb} kB | ${detail} | ${over ? "**over**" : "ok"} |`);
}

const layout = firstLoad(entries("/")["[project]/src/app/layout"] ?? []);
check("every page (the root layout)", layout.gzip, limits.layoutKb, `${layout.files} files, ${kb(layout.raw)} unpacked`);
for (const [route, limit] of Object.entries(limits.pagesKb)) {
  const page = firstLoad(Object.values(entries(route)).flat());
  check(route, page.gzip, limit, `${page.files} files, ${kb(page.raw)} unpacked`);
}
check("largest server file (not gzipped)", largestServerChunk(), limits.largestServerChunkKb);

const table = ["### First-load JavaScript, gzipped", "", "| Page | Size | Limit | | |", "| --- | --- | --- | --- | --- |", ...rows, ""].join("\n");
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, table);

if (failed) {
  console.error(
    "::error::A page's first load is over its limit. Usually a static import pulled something large into the layout: " +
      "load it on demand (webapp/src/components/on-demand.tsx). If the page really needs it, raise " +
      "scripts/ci/first-load-limits.json in the same pull request and say why.",
  );
  process.exit(1);
}
