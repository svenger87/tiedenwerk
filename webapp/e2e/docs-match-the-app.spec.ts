import { test, expect } from "@playwright/test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { LOCALES } from "../src/i18n/locales";
import { RECURRENCE_VALUES } from "../src/lib/todo-recurrence";
import { SECTION_KEYS } from "../src/lib/todo-due";

/**
 * The guides against the app they describe: commands that work on a new
 * install, repository paths that exist, and lists that name what there is.
 *
 * Each check is also run against a broken copy, which must fail it.
 */

const REPO = join(__dirname, "..", "..");
const WIKI = join(REPO, "docs", "wiki");
const read = (p: string) => readFileSync(join(REPO, p), "utf8");
const wiki = (name: string) => read(`docs/wiki/${name}.md`);
const en = JSON.parse(read("webapp/messages/en.json"));

/* ------------------------------------------------- container names in commands */

/** The part of All-in-one.md about moving an existing install, which has the old names. */
const withoutMove = (page: string, md: string) =>
  page === "All-in-one.md" ? md.replace(/^### Before you start$[\s\S]*?(?=^## )/m, "") : md;

/**
 * Docker commands that use the old name of a container new installs have too.
 * One that only older installs ever had (kinboard-realtime, kinboard-watchtower)
 * is right by its old name.
 */
function oldNameCommands(page: string, md: string): string[] {
  return withoutMove(page, md)
    .split("\n")
    .filter((line) => /\bdocker (?:exec|inspect|logs|restart|start|stop|rm|cp|ps)\b[^`]*\bkinboard(?:-(?:db|rest|webapp|cron|go2rtc|updater)\b|\s*$)/.test(line))
    // A pattern that finds both names is what a "which do I have" command needs.
    .filter((line) => !/tiedenwerk\|kinboard/.test(line))
    .map((line) => `${page}: ${line.trim()}`);
}

test.describe("commands in the wiki", () => {
  test("name a new install's containers", () => {
    const pages = readdirSync(WIKI).filter((f) => f.endsWith(".md"));
    expect(pages.length).toBeGreaterThan(30);
    expect(pages.flatMap((f) => oldNameCommands(f, readFileSync(join(WIKI, f), "utf8")))).toEqual([]);
  });

  test("an old name is caught, also in the all-in-one page outside the move", () => {
    expect(oldNameCommands("X.md", "docker inspect kinboard-webapp --format x")).toHaveLength(1);
    expect(oldNameCommands("X.md", "| Log | `docker logs kinboard-cron` |")).toHaveLength(1);
    expect(oldNameCommands("X.md", "docker ps --format '{{.Names}}' | grep kinboard")).toHaveLength(1);
    expect(oldNameCommands("X.md", "docker rm -f kinboard-watchtower")).toEqual([]);
    expect(oldNameCommands("X.md", "an older install has `kinboard-db`")).toEqual([]);
    const aio = wiki("All-in-one");
    expect(withoutMove("All-in-one.md", aio).length, "the move is a section of the page").toBeLessThan(aio.length);
    expect(oldNameCommands("All-in-one.md", `docker logs kinboard-webapp\n${aio}`)).toHaveLength(1);
  });
});

/* ------------------------------------------------------------ the port */

const PORT = read("compose.yml").match(/\$\{WEBAPP_PORT:-(\d+)\}:3000/)?.[1];

/** Addresses of Tiedenwerk with a port a new install doesn't publish. */
const wrongPorts = (text: string) =>
  [...text.matchAll(/https?:\/\/[\w.-]+:(\d+)/g)].filter((m) => m[1] !== PORT).map((m) => m[0]);

test("the addresses given to assistants and API clients use the port an install publishes", () => {
  expect(PORT).toBe("3001");
  const guide = wiki("AI-Assistants-Connecting");
  expect(guide).toContain(`:${PORT}/api/mcp`);
  expect(wrongPorts(guide)).toEqual([]);
  expect(wrongPorts(read("webapp/openapi/integration-v1.yaml"))).toEqual([]);
  expect(wrongPorts("http://tiedenwerk.local:3000/api/mcp")).toHaveLength(1);
});

/* ----------------------------------------------------- the plugin guide */

/** Repository paths a page names that don't exist. For one with a placeholder, its folder has to. */
function missingPaths(md: string): string[] {
  const out = new Set<string>();
  for (const [, named] of md.matchAll(/`((?:webapp|docs|scripts)\/[^`\s]+)`/g)) {
    const braces = named.match(/\{([^}]+)\}/);
    const paths = braces ? braces[1].split(",").map((v) => named.replace(braces[0], v)) : [named];
    for (const path of paths) {
      const fixed = path.split(/<|NNN/)[0];
      const target = fixed === path ? path : fixed.endsWith("/") ? fixed : dirname(fixed);
      if (!existsSync(join(REPO, target))) out.add(path);
      // A migration anywhere else is never run.
      else if (path.endsWith(".sql") && dirname(path) !== "webapp/docker/migrations") out.add(path);
    }
  }
  return [...out];
}

/** The English names of the plugins registry.ts lists. */
function pluginNames(): string[] {
  const registry = read("webapp/src/plugins/registry.ts");
  const listed = registry.match(/PLUGINS[^=]*=\s*\[([\s\S]*?)\]/)?.[1] ?? "";
  return [...listed.matchAll(/(\w+Plugin),/g)].map(([, name]) => {
    const dir = registry.match(new RegExp(`\\b${name} \\} from "\\./([^"]+)"`))?.[1];
    const id = read(`webapp/src/plugins/${dir}/index.ts`).match(/\bid:\s*"([^"]+)"/)?.[1] as string;
    return en.settings.plugins.label[id];
  });
}

const unnamed = (names: string[], md: string) => names.filter((n) => !md.replace(/\s+/g, " ").includes(`**${n}**`));

test.describe("the plugin guide", () => {
  const guide = wiki("Plugin-Development");

  test("names only paths that exist", () => {
    expect(guide.match(/`webapp\//g)?.length).toBeGreaterThan(15);
    expect(missingPaths(guide)).toEqual([]);
  });

  test("a file that is gone, or a migration in the wrong folder, is caught", () => {
    expect(missingPaths("`webapp/src/plugins/render-dashboard-widgets.tsx`")).toHaveLength(1);
    expect(missingPaths("`webapp/docker/migration_<id>.sql`")).toHaveLength(1);
    expect(missingPaths("`webapp/messages/{en,xx}.json`")).toEqual(["webapp/messages/xx.json"]);
  });

  test("lists every language", () => {
    const lists = [...guide.matchAll(/webapp\/messages\/\{([^}]+)\}\.json/g)].map((m) => m[1].split(",").sort());
    expect(lists.length).toBeGreaterThan(0);
    for (const list of lists) expect(list).toEqual(LOCALES.map((l) => l.code).sort());
  });

  test("and the plugin directory name every registered plugin", () => {
    const names = pluginNames();
    expect(names.length).toBeGreaterThanOrEqual(10);
    expect(unnamed(names, guide)).toEqual([]);
    expect(unnamed(names, wiki("Plugin-Directory"))).toEqual([]);
    expect(unnamed([...names, "Teleporter"], guide)).toEqual(["Teleporter"]);
  });
});

/* ------------------------------------------------------- the tasks guide */

test("the tasks guide names every repeat, priority and section the page has", () => {
  const guide = wiki("Tasks").toLowerCase();
  const sectionLabel: Record<(typeof SECTION_KEYS)[number], string> = {
    overdue: en.todos.sectionOverdue,
    recurring: en.todos.sectionRecurringDue,
    today: en.todos.sectionToday,
    upcoming: en.todos.sectionUpcoming,
    completed: en.todos.sectionCompleted,
  };
  const wanted = [
    ...[...RECURRENCE_VALUES, "custom"].map((r) => `*${en.todos.recurrence[r]}*`),
    ...SECTION_KEYS.map((k) => `| **${sectionLabel[k]}** |`),
    ...Object.values(en.todos.priority as Record<string, string>),
  ];
  expect(wanted.filter((w) => !guide.includes(w.toLowerCase()))).toEqual([]);
});

/* ------------------------------------------------------------ the README */

test("the README names the image's old name, not the new one twice", () => {
  const names = read("README.md").match(/Docker image is `([^`]+)` \(published as\s+`([^`]+)` too, until 2\.0\)/);
  expect(names?.slice(1)).toEqual(["ghcr.io/svenger87/tiedenwerk", "ghcr.io/svenger87/kinboard"]);
});
