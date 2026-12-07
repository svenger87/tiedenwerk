import { test, expect } from "@playwright/test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { act, createElement, type ComponentProps } from "react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import en from "../messages/en.json";
import { SCREEN_SERVICES, screenMayCall } from "../src/lib/ha/allowed-services";
import { scenesOf } from "../src/lib/ha/room-rows";
import type { CatalogueItem } from "../src/types/database";
import { domRender } from "./helpers/dom-render";
import type { HAEntity, HAServiceCall } from "../src/types/home-assistant";

/*
  The screens' service route forwards only lib/ha/allowed-services.ts. A
  control that sends a pair missing from it would fail for the household with
  a 403 nobody saw coming, so this spec collects what the screens can send and
  holds the list to it, both ways:

  - Statically: every object literal with `domain` and `service` handed to a
    sender (`run`, `runMany`, `callService`, `mutateAsync`) anywhere in the
    app's client code, with each side resolved to its literal values — a
    ternary to both branches, a wrapper's parameter (`call("set_hvac_mode")`)
    to every argument passed to the wrapper, and a domain read off the entity
    to the domains the sheet's dispatcher (`domainControls`) routes there.
    Anything that cannot be resolved fails, so a new shape has to be taught
    here rather than slipping past.
  - By rendering: the room-screen tile (`EntityTile`, `RunChip`) for an
    entity of every domain the sheet knows plus a group and an integration's
    own domain, in every state a control keys on, with every control pressed —
    its domain comes from the entity, so it is captured, not read.

  And the reverse: every entry in the list is sent by something, so the list
  cannot grow past what the screens use.
*/

const ROOT = join(__dirname, "..", "src");
const ENTITY_ACTIONS = join("components", "home-assistant", "entity-actions.tsx");
const ENTITY_TILE = join("components", "home-assistant", "entity-tile.tsx");

/** Callees that send a descriptor to Home Assistant (via the services route). */
const SENDERS = new Set(["run", "runMany", "callService", "mutateAsync"]);
/** Callees that take a descriptor only to look at it. */
const READERS = new Set(["dangerousAction"]);

/**
 * Descriptors whose domain is read off an entity id outside the sheet, by the
 * hook or component that builds them: who calls them decides the domains.
 * The tile's are captured by rendering it (below).
 */
const DYNAMIC_DOMAINS: Record<string, readonly string[] | "rendered"> = {
  // ToggleActions (switch, input_boolean) and AutomationActions call `toggle`.
  [`${join("hooks", "use-home-assistant.ts")}:useToggleEntity`]: ["switch", "input_boolean", "automation"],
  // A scene's or a script's id.
  [`${join("hooks", "use-home-assistant.ts")}:useActivateScene`]: ["scene", "script"],
  [`${ENTITY_TILE}:useRunControl`]: "rendered",
  [`${ENTITY_TILE}:EntityTile`]: "rendered",
};

/** Server code: not the screens. The assistant's own list is lib/home/policy.ts. */
const SKIP = [join("app", "api") + sep, join("lib", "home") + sep, join("lib", "mcp") + sep];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [full] : [];
  });
}

const parse = (file: string) =>
  ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

function walk(node: ts.Node, visit: (n: ts.Node) => void) {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

function calleeName(call: ts.CallExpression): string | undefined {
  const e = call.expression;
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return undefined;
}

/** The name of the file-level function or const a node sits in. */
function topLevelName(node: ts.Node): { name: string; body: ts.Node } | undefined {
  let n: ts.Node = node;
  while (n.parent && !ts.isSourceFile(n.parent)) n = n.parent;
  if (ts.isFunctionDeclaration(n) && n.name) return { name: n.name.text, body: n };
  if (ts.isVariableStatement(n)) {
    const decl = n.declarationList.declarations[0];
    if (decl && ts.isIdentifier(decl.name)) return { name: decl.name.text, body: n };
  }
  return undefined;
}

/** Sheet component → the domains `domainControls` routes to it. */
function dispatcherDomains(file: ts.SourceFile): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  walk(file, (n) => {
    if (!ts.isFunctionDeclaration(n) || n.name?.text !== "domainControls") return;
    walk(n, (s) => {
      if (!ts.isSwitchStatement(s)) return;
      let labels: string[] = [];
      for (const clause of s.caseBlock.clauses) {
        if (ts.isCaseClause(clause) && ts.isStringLiteral(clause.expression)) labels.push(clause.expression.text);
        if (clause.statements.length === 0) continue;
        walk(clause, (j) => {
          if ((ts.isJsxSelfClosingElement(j) || ts.isJsxOpeningElement(j)) && ts.isIdentifier(j.tagName)) {
            const set = out.get(j.tagName.text) ?? new Set<string>();
            labels.forEach((l) => set.add(l));
            out.set(j.tagName.text, set);
          }
        });
        labels = [];
      }
    });
  });
  return out;
}

/** The labels of the `case` a node sits in, when the switch is on `domain` (fall-through included). */
function enclosingDomainCase(node: ts.Node): string[] | undefined {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (!ts.isCaseClause(n)) continue;
    const block = n.parent;
    const sw = block.parent;
    if (!ts.isSwitchStatement(sw) || sw.expression.getText() !== "domain") return undefined;
    const clauses = block.clauses;
    let i = clauses.indexOf(n);
    const labels: string[] = [];
    while (i >= 0) {
      const c = clauses[i];
      if (!ts.isCaseClause(c) || !ts.isStringLiteral(c.expression)) return undefined;
      labels.push(c.expression.text);
      i -= 1;
      if (i >= 0 && clauses[i].statements.length > 0) break;
    }
    return labels;
  }
  return undefined;
}

class Unresolved extends Error {}

/** Every string an expression can be, or throws Unresolved. */
function literals(expr: ts.Expression, scope: ts.Node, seen = new Set<ts.Node>()): string[] {
  if (seen.has(expr)) throw new Unresolved(expr.getText());
  seen.add(expr);
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return [expr.text];
  if (ts.isParenthesizedExpression(expr)) return literals(expr.expression, scope, seen);
  if (ts.isConditionalExpression(expr)) return [...literals(expr.whenTrue, scope, seen), ...literals(expr.whenFalse, scope, seen)];
  if (ts.isIdentifier(expr)) return identifierLiterals(expr, scope, seen);
  throw new Unresolved(expr.getText());
}

function identifierLiterals(id: ts.Identifier, scope: ts.Node, seen: Set<ts.Node>): string[] {
  // The nearest enclosing function that declares it as a parameter, or a const in scope.
  for (let n: ts.Node | undefined = id.parent; n; n = n.parent) {
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n)) {
      const index = n.parameters.findIndex((p) => ts.isIdentifier(p.name) && p.name.text === id.text);
      if (index >= 0) return parameterLiterals(n, index, scope, seen);
    }
    if (ts.isBlock(n) || ts.isSourceFile(n)) {
      for (const st of n.statements) {
        if (!ts.isVariableStatement(st)) continue;
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === id.text && d.initializer) return literals(d.initializer, scope, seen);
        }
      }
    }
  }
  throw new Unresolved(id.text);
}

/** Parameter `index` of a wrapper (`const call = (service, data) => run({...})`): every argument passed there. */
function parameterLiterals(
  fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration,
  index: number,
  scope: ts.Node,
  seen: Set<ts.Node>,
): string[] {
  const param = fn.parameters[index];
  const decl = fn.parent;
  const name = ts.isFunctionDeclaration(fn) ? fn.name?.text : ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) ? decl.name.text : undefined;
  if (!name) throw new Unresolved(fn.getText().slice(0, 80));
  const out: string[] = [];
  let calls = 0;
  walk(scope, (n) => {
    if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || n.expression.text !== name) return;
    calls += 1;
    const arg = n.arguments[index];
    if (arg) out.push(...literals(arg, scope, seen));
    else if (param.initializer) out.push(...literals(param.initializer, scope, seen));
    else throw new Unresolved(n.getText());
  });
  if (calls === 0) throw new Unresolved(`${name}: never called`);
  return out;
}

function property(obj: ts.ObjectLiteralExpression, key: string): ts.Expression | undefined {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === key) return p.initializer;
    if (ts.isShorthandPropertyAssignment(p) && p.name.text === key) return p.name;
  }
  return undefined;
}

interface Collected {
  pairs: Map<string, string[]>; // "domain.service" → where
  problems: string[];
  rendered: number;
  hits: Set<string>;
}

function collectStatically(): Collected {
  const pairs = new Map<string, string[]>();
  const problems: string[] = [];
  const hits = new Set<string>();
  let rendered = 0;
  for (const full of sourceFiles(ROOT)) {
    const rel = relative(ROOT, full);
    if (SKIP.some((s) => rel.startsWith(s))) continue;
    const text = readFileSync(full, "utf8");
    if (!/\bdomain\b/.test(text) || !/\bservice\b/.test(text)) continue;
    const file = parse(full);
    const sheet = rel === ENTITY_ACTIONS ? dispatcherDomains(file) : undefined;
    walk(file, (n) => {
      if (!ts.isObjectLiteralExpression(n)) return;
      const domainExpr = property(n, "domain");
      const serviceExpr = property(n, "service");
      if (!domainExpr || !serviceExpr) return;
      const where = `${rel}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
      const call = n.parent;
      if (!ts.isCallExpression(call) || !call.arguments.includes(n)) {
        problems.push(`${where}: a descriptor not passed straight to a call; teach this spec where it goes`);
        return;
      }
      const callee = calleeName(call);
      if (callee && READERS.has(callee)) return;
      if (!callee || !SENDERS.has(callee)) {
        problems.push(`${where}: a descriptor handed to ${callee ?? "?"}; add it to SENDERS or READERS`);
        return;
      }
      const top = topLevelName(n);
      try {
        let domains: string[];
        if (ts.isStringLiteral(domainExpr)) {
          domains = [domainExpr.text];
        } else {
          const key = `${rel}:${top?.name}`;
          const byCase = enclosingDomainCase(n);
          const routed = top && sheet?.get(top.name);
          const manual = DYNAMIC_DOMAINS[key];
          if (manual === "rendered") {
            rendered += 1;
            hits.add(key);
            return;
          }
          if (byCase) domains = byCase;
          else if (routed) domains = [...routed];
          else if (manual) {
            hits.add(key);
            domains = [...manual];
          } else throw new Unresolved(`domain ${domainExpr.getText()} in ${key}`);
        }
        const services = literals(serviceExpr, top?.body ?? file);
        for (const d of domains) {
          for (const s of services) {
            const pair = `${d}.${s}`;
            pairs.set(pair, [...(pairs.get(pair) ?? []), where]);
          }
        }
      } catch (err) {
        if (err instanceof Unresolved) problems.push(`${where}: cannot resolve ${err.message}`);
        else throw err;
      }
    });
  }
  return { pairs, problems, rendered, hits };
}

const allowedPairs = () => Object.entries(SCREEN_SERVICES).flatMap(([d, list]) => list.map((s) => `${d}.${s}`));

test.describe("static: what the app's code sends", () => {
  const collected = collectStatically();

  test("every descriptor is resolved to literal domains and services", () => {
    expect(collected.problems).toEqual([]);
    expect(collected.pairs.size).toBeGreaterThan(100);
    // The tile's own descriptors are left to the render test below.
    expect(collected.rendered).toBeGreaterThan(0);
    expect([...collected.hits].sort()).toEqual(Object.keys(DYNAMIC_DOMAINS).sort());
  });

  test("every pair the screens send is on the allowlist", () => {
    const missing = [...collected.pairs.entries()]
      .filter(([pair]) => {
        const [domain, service] = pair.split(".");
        return !screenMayCall(domain, service);
      })
      .map(([pair, where]) => `${pair} (${where.join(", ")})`);
    expect(missing).toEqual([]);
  });

  test("every pair on the allowlist is sent by something", () => {
    expect(allowedPairs().filter((pair) => !collected.pairs.has(pair))).toEqual([]);
  });

  test("known controls are found, so the scan is not vacuous", () => {
    for (const pair of [
      "light.turn_off", // room-status All off
      "homeassistant.turn_on", // the sheet's fallback
      "climate.set_hvac_mode", // a wrapper's argument
      "cover.open_cover_tilt", // tiltService
      "media_player.play_media", // the media plugin
      "automation.trigger",
      "input_datetime.set_datetime",
      "date.set_value", // a case of the sheet's own switch on the domain
      "switch.turn_on", // useToggleEntity
    ]) {
      expect(collected.pairs.has(pair), pair).toBe(true);
    }
    expect(collected.pairs.has("input_datetime.set_value")).toBe(false);
  });
});

test.describe("rendered: what the room-screen tile sends", () => {
  type Tiles = typeof import("../src/components/home-assistant/entity-tile");

  const sheetDomains = (() => {
    const map = dispatcherDomains(parse(join(ROOT, ENTITY_ACTIONS)));
    return [...new Set([...map.values()].flatMap((s) => [...s]))];
  })();

  const STATES = ["on", "off", "locked", "unlocked", "open", "closed", "opening", "playing", "paused", "idle", "heat", "5", "a", "unknown"];
  const ATTRIBUTES = {
    supported_features: 0x7fffffff,
    temperature: 20,
    min_temp: 7,
    max_temp: 30,
    target_temp_step: 0.5,
    current_position: 40,
    options: ["a", "b"],
    mode: "box",
    min: 0,
    max: 10,
    step: 1,
  };

  test("every control on a tile of any domain sends an allowed pair", async () => {
    const dom = await domRender();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    for (const key of Object.keys(require.cache)) {
      if (/[\\/]@radix-ui[\\/]|[\\/]src[\\/](components|hooks)[\\/]/.test(key)) delete require.cache[key];
    }
    const tiles = require("../src/components/home-assistant/entity-tile") as Tiles;
    const sent: HAServiceCall[] = [];
    const run = async (_id: string, _expected: string | null, call: HAServiceCall) => {
      sent.push(call);
      return true;
    };
    const intl: Omit<ComponentProps<typeof NextIntlClientProvider>, "children"> = { locale: "en", messages: en, timeZone: "UTC" };
    const domains = [...sheetDomains, "group", "tesla_custom"];
    expect(domains.length).toBeGreaterThan(30);
    try {
      for (const domain of domains) {
        for (const state of STATES) {
          const id = `${domain}.probe`;
          const e: HAEntity = {
            entity_id: id,
            domain,
            name: id,
            state,
            attributes: { friendly_name: id, ...ATTRIBUTES },
            last_changed: "2026-12-07T10:00:00Z",
          };
          const common = { entityId: id, entity: e, displayState: state === "unknown" ? undefined : state, name: id, loading: false, run, runTapTwice: false };
          // A chip is drawn only for what the scenes row takes (room-rows.ts scenesOf).
          const chip = scenesOf([{ entity_id: id, name: id, position: 0 } as unknown as CatalogueItem], []).length > 0;
          for (const node of [
            createElement(tiles.EntityTile, { ...common, size: "regular", onOpen: () => {} }),
            ...(chip ? [createElement(tiles.RunChip, common)] : []),
          ]) {
            await dom.render(createElement(QueryClientProvider, { client }, createElement(NextIntlClientProvider, intl as ComponentProps<typeof NextIntlClientProvider>, node)));
            const controls = Array.from(
              dom.document.querySelectorAll<HTMLElement>("button, [role='switch'], select"),
            ).filter((el) => !el.hasAttribute("data-tile-open"));
            for (const el of controls) {
              if (el instanceof dom.window.HTMLSelectElement) {
                const option = Array.from(el.options).find((o) => !o.disabled && o.value !== el.value);
                if (!option) continue;
                await act(async () => {
                  el.value = option.value;
                  el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
                });
              } else {
                await act(async () => el.click());
              }
            }
            await dom.render(null);
          }
        }
      }
    } finally {
      dom.close();
      client.clear();
    }
    const pairs = new Set(sent.map((c) => `${c.domain}.${c.service}`));
    // Not vacuous: the tile's kinds all fired.
    for (const pair of [
      "light.turn_on",
      "scene.turn_on",
      "button.press",
      "lock.unlock",
      "cover.stop_cover",
      "valve.open_valve",
      "media_player.media_play_pause",
      "climate.set_temperature",
      "number.set_value",
      "select.select_option",
    ]) {
      expect(pairs.has(pair), pair).toBe(true);
    }
    const missing = [...pairs].filter((pair) => {
      const [domain, service] = pair.split(".");
      return !screenMayCall(domain, service);
    });
    expect(missing).toEqual([]);
  });
});
