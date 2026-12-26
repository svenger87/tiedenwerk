import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";

/**
 * The desktop app's Connect screen (desktop/ui/app.js) on a PC nobody is at:
 * the real script, with a stub page and a virtual clock. A saved server is
 * tried again through everything that passes by itself, and only what needs a
 * person stops it.
 */

const ui = (file: string) => readFileSync(resolve("../desktop/ui", file), "utf8");

interface Screen {
  [selector: string]: { textContent: string; hidden: boolean };
}

/** Runs Connect for `seconds`, the app answering each connect with `errors` in turn (the last one stays; null connects). */
async function run(errors: Array<string | null>, seconds: number, state: Record<string, unknown> = {}) {
  let now = 0;
  let nextId = 0;
  let connects = 0;
  let timers: Array<{ id: number; at: number; run: () => void }> = [];
  const elements: Screen = {};
  const element = () => ({
    textContent: "",
    hidden: false,
    value: "",
    dataset: {},
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener() {},
    setAttribute() {},
    focus() {},
    replaceChildren() {},
  });
  const invoke = async (command: string) => {
    if (command === "connect_state") {
      return { saved: "https://home.example/", crashed: false, identityProblem: null, triesAgainIn: null, ...state };
    }
    if (command === "connect_server") {
      const error = errors[Math.min(connects, errors.length - 1)];
      connects += 1;
      if (error !== null) throw error;
    }
    return command === "discover_servers" ? [] : null;
  };
  const context: Record<string, unknown> = {
    navigator: { languages: ["en"] },
    Date: { now: () => now },
    document: {
      documentElement: {},
      body: element(),
      querySelector: (selector: string) => (elements[selector] ??= element()),
      querySelectorAll: () => [],
      createElement: element,
    },
    setTimeout: (callback: () => void, ms: number) => {
      timers.push({ id: ++nextId, at: now + ms, run: callback });
      return nextId;
    },
    clearTimeout: (id: number) => {
      timers = timers.filter((timer) => timer.id !== id);
    },
    __TAURI__: { core: { invoke } },
  };
  context.window = context;
  createContext(context);
  runInContext(ui("i18n.js"), context);
  runInContext(ui("app.js"), context);
  const settle = () => new Promise((done) => setTimeout(done, 0));
  await settle();
  for (;;) {
    timers.sort((a, b) => a.at - b.at);
    if (!timers.length || timers[0].at > seconds * 1000) break;
    const timer = timers.shift()!;
    now = timer.at;
    timer.run();
    await settle();
  }
  return { connects, form: elements["#connect-form"], elements };
}

test.describe("the saved server at start", () => {
  for (const error of ["unreachable", "not-ready", "not-tiedenwerk", "no-identity", "certificate", "internal"]) {
    test(`${error}: tried again every ten seconds, without the address form`, async () => {
      const { connects, form } = await run([error], 600);
      expect(connects).toBeGreaterThan(50);
      expect(form.hidden).toBe(true);
    });
  }

  test("a proxy's 404 in between does not end the retries", async () => {
    const { connects, elements } = await run(["unreachable", "not-tiedenwerk", "not-ready", null], 600);
    expect(connects).toBe(4);
    expect(elements["#status"].textContent).toBe("Connected. Opening Tiedenwerk…");
  });

  test("the waiting screen says why, except when the server is simply away", async () => {
    const away = await run(["unreachable"], 30);
    expect(away.elements["#offline-reason"].hidden).toBe(true);
    const proxy = await run(["not-tiedenwerk"], 30);
    expect(proxy.elements["#offline-reason"].hidden).toBe(false);
    expect(proxy.elements["#offline-reason"].textContent).toContain("doesn't answer like a Tiedenwerk server");
    const unproven = await run(["no-identity"], 30);
    expect(unproven.elements["#offline-reason"].textContent).toContain("keeps trying");
  });

  for (const error of ["identity-changed", "identity-invalid"]) {
    test(`${error}: stops and asks`, async () => {
      const { connects, form, elements } = await run([error], 600);
      expect(connects).toBe(1);
      expect(form.hidden).toBe(true);
      expect(elements["#identity-panel"].hidden).toBe(false);
    });
  }

  test("a server that is too old: stops with the form", async () => {
    const { connects, form } = await run(["too-old:1.17.2"], 600);
    expect(connects).toBe(1);
    expect(form.hidden).toBe(false);
  });
});

test.describe("after three crashes", () => {
  test("a wall screen counts down to its own restart", async () => {
    const { connects, elements } = await run([null], 125, { crashed: true, triesAgainIn: 600 });
    expect(connects).toBe(0);
    expect(elements["#crash-panel"].hidden).toBe(false);
    expect(elements["#crash-body"].textContent).toContain("in 7:55");
  });

  test("elsewhere the message waits for someone", async () => {
    const { connects, elements } = await run([null], 125, { crashed: true });
    expect(connects).toBe(0);
    expect(elements["#crash-body"]).toBeUndefined(); // the sentence of index.html stays
  });
});

test("every language has every sentence", () => {
  const source = ui("i18n.js");
  const keys = (lang: string) => {
    const block = source.split(new RegExp(`\\n    ${lang}: \\{`))[1].split("\n    },")[0];
    return [...new Set([...block.matchAll(/^ {6}["']?([\w.-]+)["']?:/gm)].map((m) => m[1]))].sort();
  };
  for (const lang of ["de", "fr", "zh"]) expect(keys(lang), lang).toEqual(keys("en"));
});
