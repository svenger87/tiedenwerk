import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useFamilyStore } from "../src/stores/family-store";
import { HA_TOKEN_REJECTED, isHaTokenRejected } from "../src/lib/ha-connection";
import { domRender, type DomRender } from "./helpers/dom-render";
import type { Family } from "../src/types/database";
import type { HAEntity } from "../src/types/home-assistant";

/*
  One Home Assistant poll per family, shared by every screen and card.

  Each caller of useHomeAssistantEntityStates had its own query keyed on its
  own list of ids, so the room screen, the Home screen's device menu, every
  vehicle card, the energy page, the screensaver and the media player each
  polled /api/homeassistant/states on their own clock, and the server asked
  Home Assistant once per poll. useHaStates is one query per family against
  /api/homeassistant/family-states; useEntity, useEntities and the old hook
  are selectors over it.
*/

const FAMILY = "fam-ha-states";
const SRC = join(__dirname, "..", "src");
const read = (...parts: string[]) => readFileSync(join(SRC, ...parts), "utf8");

const entity = (id: string, state = "on"): HAEntity => ({
  entity_id: id,
  domain: id.split(".")[0],
  name: id,
  state,
  attributes: { friendly_name: id },
  last_changed: "2026-12-07T10:00:00Z",
});

const STATES = [entity("light.a"), entity("light.b", "off"), entity("sensor.c", "21.5")];

type Hooks = typeof import("../src/hooks/use-ha-states");
type OldHook = typeof import("../src/hooks/use-home-assistant");

test.describe("useHaStates: one poll per family", () => {
  let dom: DomRender;
  let client: QueryClient;
  let familyStates: number;
  let oldStates: number;
  let answer: () => Response;
  let settings: { url: string; access_token?: string };
  const realFetch = globalThis.fetch;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const ok = () => json({ entities: STATES, fetchedAt: "2026-12-07T10:00:05.000Z" });
  const refused = () => json({ error: "Home Assistant refused the saved token", code: HA_TOKEN_REJECTED }, 502);

  /** What the rendered components saw, by name, as JSON. */
  const seen = () =>
    Object.fromEntries(
      Array.from(dom.document.querySelectorAll("[data-probe]")).map((el) => [
        el.getAttribute("data-probe"),
        JSON.parse(el.textContent ?? "null"),
      ]),
    );
  const until = async (ready: () => boolean) => {
    for (let waited = 0; !ready() && waited < 2_000; waited += 25) await dom.wait(25);
  };

  test.beforeEach(async () => {
    familyStates = 0;
    oldStates = 0;
    answer = ok;
    settings = { url: "http://ha.local:8123", access_token: "••••" };
    useFamilyStore.setState({ family: { id: FAMILY, name: "Test" } as Family });
    globalThis.fetch = (async (input: string) => {
      const url = String(input);
      if (url.startsWith("/api/settings")) return json({ value: settings });
      if (url.startsWith("/api/homeassistant/family-states")) {
        familyStates++;
        expect(new URL(url, "http://x").searchParams.get("family_id")).toBe(FAMILY);
        return answer();
      }
      if (url.startsWith("/api/homeassistant/states")) {
        oldStates++;
        return json({ entities: STATES });
      }
      return json({ error: "not stubbed" }, 404);
    }) as typeof fetch;
    dom = await domRender();
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  test.afterEach(async () => {
    await dom.render(null);
    dom.close();
    client.clear();
    globalThis.fetch = realFetch;
    useFamilyStore.setState({ family: null });
  });

  async function mount(...probes: Array<() => unknown>) {
    const wrapped = probes.map((probe, i) =>
      createElement(
        function Probe() {
          return createElement("pre", { "data-probe": String(i) }, JSON.stringify(probe() ?? null));
        },
        { key: i },
      ),
    );
    await dom.render(createElement(QueryClientProvider, { client }, ...wrapped));
  }

  const hooks = () => require("../src/hooks/use-ha-states") as Hooks;
  const ids = (list: Array<{ entity_id: string }>) => list.map((e) => e.entity_id);

  test("two components with different id lists make one request, in the order they asked", async () => {
    const { useEntities } = hooks();
    await mount(
      () => {
        const r = useEntities(["sensor.c", "light.a"]);
        return { ids: ids(r.entities), isLoading: r.isLoading };
      },
      () => {
        const r = useEntities(["light.b", "light.gone", "light.a"]);
        return { ids: ids(r.entities), isLoading: r.isLoading };
      },
    );
    await until(() => seen()["0"]?.ids.length === 2 && seen()["1"]?.ids.length === 2);
    expect(seen()["0"]).toEqual({ ids: ["sensor.c", "light.a"], isLoading: false });
    // An id the family's answer does not hold is left out, not padded.
    expect(seen()["1"]).toEqual({ ids: ["light.b", "light.a"], isLoading: false });
    expect(familyStates).toBe(1);
    expect(oldStates).toBe(0);
  });

  test("an entity that is not in the answer is undefined, and not still loading", async () => {
    const { useEntity } = hooks();
    await mount(
      () => {
        const r = useEntity("light.gone");
        return { entity: r.entity ?? "none", isLoading: r.isLoading, tokenRejected: r.tokenRejected };
      },
      () => useEntity("light.a").entity?.state,
    );
    await until(() => seen()["1"] === "on");
    expect(seen()["0"]).toEqual({ entity: "none", isLoading: false, tokenRejected: false });
    expect(familyStates).toBe(1);
  });

  test("the old hook reads the same query, with the shape its callers use", async () => {
    const { useHomeAssistantEntityStates } = require("../src/hooks/use-home-assistant") as OldHook;
    const { useEntities } = hooks();
    await mount(
      () => {
        const r = useHomeAssistantEntityStates(["light.b", "light.gone"], true, 5_000);
        return { ids: ids(r.data ?? []), isError: r.isError, isPending: r.isPending, refetch: typeof r.refetch };
      },
      () => ids(useEntities(["light.a"]).entities),
    );
    await until(() => seen()["0"]?.ids.length === 1);
    expect(seen()["0"]).toEqual({ ids: ["light.b"], isError: false, isPending: false, refetch: "function" });
    expect(seen()["1"]).toEqual(["light.a"]);
    expect(familyStates).toBe(1);
    expect(oldStates).toBe(0);
  });

  test("a caller that says it is not connected gets nothing and asks nothing", async () => {
    const { useHomeAssistantEntityStates } = require("../src/hooks/use-home-assistant") as OldHook;
    await mount(() => {
      const r = useHomeAssistantEntityStates(["light.a"], false);
      return { data: r.data ?? null, isLoading: r.isLoading };
    });
    await dom.wait(200);
    expect(seen()["0"]).toEqual({ data: null, isLoading: false });
    expect(familyStates).toBe(0);
  });

  test("an address without a token is not connected: no request", async () => {
    settings = { url: "http://ha.local:8123" };
    const { useEntity } = hooks();
    await mount(() => {
      const r = useEntity("light.a");
      return { entity: r.entity ?? "none", isLoading: r.isLoading };
    });
    await dom.wait(200);
    expect(seen()["0"]).toEqual({ entity: "none", isLoading: false });
    expect(familyStates).toBe(0);
  });

  test("a refused token says so, stops the polling, and a retry starts it again", async () => {
    answer = refused;
    const { useEntities, useEntity, HA_STATES_POLL_MS } = hooks();
    const { useHomeAssistantEntityStates } = require("../src/hooks/use-home-assistant") as OldHook;
    expect(HA_STATES_POLL_MS).toBe(10_000);
    const refetchers: Array<() => void> = [];
    await mount(
      () => {
        const r = useEntities(["light.a"]);
        refetchers[0] = r.refetch;
        return { ids: ids(r.entities), isError: r.isError, tokenRejected: r.tokenRejected };
      },
      () => useEntity("light.a").tokenRejected,
      // The room screen's banner reads the old hook's error.
      () => {
        const r = useHomeAssistantEntityStates(["light.a"], true);
        return { isError: r.isError, rejected: isHaTokenRejected(r.error) };
      },
    );
    await until(() => seen()["0"]?.tokenRejected === true);
    expect(seen()["0"]).toEqual({ ids: [], isError: true, tokenRejected: true });
    expect(seen()["1"]).toBe(true);
    expect(seen()["2"]).toEqual({ isError: true, rejected: true });
    expect(familyStates).toBe(1);

    // Every observer of the one query stops polling while the token is refused.
    const query = client.getQueryCache().find({ queryKey: ["ha-states", FAMILY] })!;
    expect(query, "the query is keyed on the family").toBeTruthy();
    const intervals = () =>
      query.observers.map((o) => {
        const interval = o.options.refetchInterval;
        return typeof interval === "function" ? interval(query) : interval;
      });
    expect(query.observers.length).toBeGreaterThan(0);
    expect(intervals().every((i) => i === false)).toBe(true);
    for (const o of query.observers) expect(o.options.refetchIntervalInBackground).toBe(false);

    // Reconnected: a retry asks again, and the polling comes back.
    answer = ok;
    refetchers[0]();
    await until(() => seen()["0"]?.ids.length === 1);
    expect(seen()["0"]).toEqual({ ids: ["light.a"], isError: false, tokenRejected: false });
    expect(seen()["1"]).toBe(false);
    expect(familyStates).toBe(2);
    expect(intervals().every((i) => i === HA_STATES_POLL_MS)).toBe(true);
  });
});

test.describe("useHaStates: what is left of the per-screen polls", () => {
  const hook = read("hooks", "use-home-assistant.ts");

  test("only the settings entity picker still asks /api/homeassistant/states", () => {
    const asks = hook.split("fetch(`/api/homeassistant/states").length - 1;
    expect(asks).toBe(1);
    const picker = hook.slice(
      hook.indexOf("export function useHomeAssistantEntities("),
      hook.indexOf("export function useHomeAssistantEntityStates("),
    );
    expect(picker).toContain("fetch(`/api/homeassistant/states");
  });

  test("a service call and a reconnect refresh the shared poll", () => {
    const call = hook.slice(hook.indexOf("export function useCallService("));
    expect(call.slice(0, 1500)).toContain('queryClient.invalidateQueries({ queryKey: ["ha-states", family?.id] });');
    const save = hook.slice(hook.indexOf("export function useSaveHomeAssistantSettings("));
    expect(save.slice(0, 3000)).toContain('queryClient.invalidateQueries({ queryKey: ["ha-states", family?.id] });');
  });

  test("the shared query polls on its own clock, not in the background", () => {
    const states = read("hooks", "use-ha-states.ts");
    expect(states).toContain('queryKey: ["ha-states", familyId]');
    expect(states).toContain("refetchIntervalInBackground: false");
    expect(states).toContain("fetch(`/api/homeassistant/family-states?");
  });
});
