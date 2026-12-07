import { test, expect } from "@playwright/test";
import { createElement, type ComponentProps } from "react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import en from "../messages/en.json";
import { useFamilyStore } from "../src/stores/family-store";
import { HA_TOKEN_REJECTED } from "../src/lib/ha-connection";
import { domRender, type DomRender } from "./helpers/dom-render";
import type { CatalogueItem, Family, Room } from "../src/types/database";
import type { HAEntity } from "../src/types/home-assistant";

/*
  useHaRooms: the room screen's rooms, devices, favourites, scenes and states
  in one hook, so the Home screen's device menu can read exactly what the room
  screen reads.

  Rendered for real in jsdom over stubbed endpoints: the rooms, the catalogue,
  the Home Assistant setting and the family's one shared poll
  (/api/homeassistant/family-states).
*/

const FAMILY = "fam-ha-rooms";

const room = (id: string, name: string, position: number): Room => ({
  id,
  name,
  position,
  family_id: FAMILY,
  icon: null,
  color: null,
  created_at: "",
  updated_at: "",
});

const row = (id: string, over: Partial<CatalogueItem> = {}): CatalogueItem => ({
  id,
  name: id,
  kind: "ha_entity",
  entity_id: `light.${id}`,
  builtin_key: null,
  family_id: FAMILY,
  room: null,
  room_id: null,
  position: 0,
  favourite: false,
  favourite_position: null,
  all_off: false,
  image_url: null,
  created_at: "",
  updated_at: "",
  ...over,
});

const entity = (id: string, state = "on"): HAEntity => ({
  entity_id: id,
  domain: id.split(".")[0],
  name: id,
  state,
  attributes: { friendly_name: id },
  last_changed: "2026-12-07T10:00:00Z",
});

const ROOMS = [room("kitchen", "Kitchen", 0), room("living", "Living room", 1), room("empty", "Attic", 2)];

/*
  As GET /api/catalogue sends it: ordered by position across the whole family,
  while positions count within a room (#855) — so the rooms come interleaved.
*/
const CATALOGUE = [
  row("k-hood", { room_id: "kitchen", position: 0, favourite: true, favourite_position: 2 }),
  row("l-lamp", { room_id: "living", position: 0 }),
  row("gone", { room_id: "deleted-room", position: 0 }),
  row("loose", { position: 0, favourite: true, favourite_position: 0 }),
  row("l-scene", { entity_id: "scene.movie", room_id: "living", position: 1 }),
  row("k-ceiling", { room_id: "kitchen", position: 1, favourite: true, favourite_position: 1 }),
  row("bike", { kind: "builtin", entity_id: null, room_id: "kitchen", position: 2 }),
  row("k-kettle", { entity_id: "switch.kettle", room_id: "kitchen", position: 3, all_off: true }),
];

const INTL: Omit<ComponentProps<typeof NextIntlClientProvider>, "children"> = { locale: "en", messages: en, timeZone: "UTC" };

type Answer = () => Response | Promise<Response>;

test.describe("useHaRooms", () => {
  let dom: DomRender;
  let client: QueryClient;
  let familyStates: number;
  let answers: Record<"settings" | "rooms" | "catalogue" | "states", Answer>;
  const realFetch = globalThis.fetch;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  /** An answer held back until `release()`. */
  const held = (respond: () => Response) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    return { answer: async () => (await gate, respond()), release: () => release() };
  };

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
    answers = {
      settings: () => json({ value: { url: "http://ha.local:8123", access_token: "••••" } }),
      rooms: () => json({ rooms: ROOMS }),
      catalogue: () => json({ items: CATALOGUE }),
      states: () =>
        json({
          entities: [entity("light.k-hood", "off"), entity("light.k-ceiling"), entity("switch.kettle"), entity("light.l-lamp")],
          fetchedAt: "2026-12-07T10:00:05.000Z",
        }),
    };
    useFamilyStore.setState({ family: { id: FAMILY, name: "Test" } as Family });
    globalThis.fetch = (async (input: string) => {
      const url = String(input);
      if (url.startsWith("/api/settings")) return answers.settings();
      if (url.startsWith("/api/rooms")) return answers.rooms();
      if (url.startsWith("/api/catalogue")) return answers.catalogue();
      if (url.startsWith("/api/homeassistant/family-states")) {
        familyStates++;
        return answers.states();
      }
      return json({ error: "not stubbed" }, 404);
    }) as typeof fetch;
    dom = await domRender();
    for (const key of Object.keys(require.cache)) {
      if (/[\\/]@radix-ui[\\/]|[\\/]src[\\/](components|hooks)[\\/]/.test(key)) delete require.cache[key];
    }
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  test.afterEach(async () => {
    await dom.render(null);
    dom.close();
    client.clear();
    globalThis.fetch = realFetch;
    useFamilyStore.setState({ family: null });
  });

  type Result = ReturnType<typeof import("../src/hooks/use-ha-rooms").useHaRooms>;

  /** Each probe gets the hook's result and returns what to record. */
  async function mount(...probes: Array<(r: Result) => unknown>) {
    const { useHaRooms } = require("../src/hooks/use-ha-rooms") as typeof import("../src/hooks/use-ha-rooms");
    const wrapped = probes.map((probe, i) =>
      createElement(
        function Probe() {
          const r = useHaRooms();
          return createElement(
            "div",
            null,
            createElement("pre", { "data-probe": String(i) }, JSON.stringify(probe(r) ?? null)),
            r.action.dialog,
          );
        },
        { key: i },
      ),
    );
    await dom.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(NextIntlClientProvider, INTL as ComponentProps<typeof NextIntlClientProvider>, ...wrapped),
      ),
    );
  }

  const ids = (list: Array<{ id: string }>) => list.map((x) => x.id);

  test("rows group by room_id in each room's position order; a plain thing is not a device", async () => {
    await mount((r) => ({
      status: r.status,
      byRoom: Object.fromEntries(Array.from(r.byRoom, ([id, rows]) => [id, ids(rows)])),
      rooms: ids(r.rooms),
    }));
    await until(() => seen()["0"]?.status === "ready");
    expect(seen()["0"].rooms).toEqual(["kitchen", "living", "empty"]);
    expect(seen()["0"].byRoom).toEqual({
      kitchen: ["k-hood", "k-ceiling", "k-kettle"],
      living: ["l-lamp", "l-scene"],
      empty: [],
    });
  });

  test("rows the cache holds out of order still come out in each room's position order", async () => {
    answers.catalogue = () => json({ items: [...CATALOGUE].reverse() });
    await mount((r) => ({
      status: r.status,
      byRoom: Object.fromEntries(Array.from(r.byRoom, ([id, rows]) => [id, ids(rows)])),
      rows: ids(r.rows.byRoom.get("kitchen") ?? []),
    }));
    await until(() => seen()["0"]?.status === "ready");
    expect(seen()["0"].byRoom).toEqual({
      kitchen: ["k-hood", "k-ceiling", "k-kettle"],
      living: ["l-lamp", "l-scene"],
      empty: [],
    });
    // The room screen's own list keeps the plain things, in their place.
    expect(seen()["0"].rows).toEqual(["k-hood", "k-ceiling", "bike", "k-kettle"]);
  });

  test("a row whose room no longer exists lands in unroomed, beside the room-less ones", async () => {
    await mount((r) => ({ status: r.status, unroomed: ids(r.unroomed) }));
    await until(() => seen()["0"]?.status === "ready");
    expect(seen()["0"].unroomed).toEqual(["gone", "loose"]);
  });

  test("favourites by favourite_position; scenes and All-off switches from the catalogue; states from the snapshot", async () => {
    await mount((r) => ({
      status: r.status,
      isConnected: r.isConnected,
      favourites: ids(r.favourites),
      scenes: ids(r.scenes),
      allOff: Array.from(r.allOffSwitches),
      states: Object.fromEntries(Array.from(r.stateByEntity, ([id, e]) => [id, e.state])),
    }));
    await until(() => seen()["0"]?.status === "ready" && Object.keys(seen()["0"].states).length > 0);
    expect(seen()["0"]).toEqual({
      status: "ready",
      isConnected: true,
      favourites: ["loose", "k-ceiling", "k-hood"],
      scenes: ["l-scene"],
      allOff: ["switch.kettle"],
      states: { "light.k-hood": "off", "light.k-ceiling": "on", "switch.kettle": "on", "light.l-lamp": "on" },
    });
  });

  test("status is loading until rooms, catalogue and snapshot are all in", async () => {
    const rooms = held(() => json({ rooms: ROOMS }));
    const catalogue = held(() => json({ items: CATALOGUE }));
    const states = held(() => json({ entities: [entity("light.k-hood")], fetchedAt: "" }));
    answers.rooms = rooms.answer;
    answers.catalogue = catalogue.answer;
    answers.states = states.answer;
    await mount((r) => r.status);
    await dom.wait(100);
    expect(seen()["0"]).toBe("loading");
    rooms.release();
    await dom.wait(100);
    expect(seen()["0"]).toBe("loading");
    catalogue.release();
    await dom.wait(100);
    // The poll has not answered yet: every tile would say "Not reachable".
    expect(seen()["0"]).toBe("loading");
    states.release();
    await until(() => seen()["0"] === "ready");
    expect(seen()["0"]).toBe("ready");
  });

  for (const failing of ["rooms", "catalogue", "states"] as const) {
    test(`status is error when the ${failing} request fails`, async () => {
      answers[failing] = () => json({ error: "boom" }, 500);
      await mount((r) => r.status);
      await until(() => seen()["0"] === "error");
      expect(seen()["0"]).toBe("error");
    });
  }

  test("a failed background poll over cached states stays ready and says statesError", async () => {
    let refetch: (() => void) | undefined;
    await mount((r) => {
      refetch = r.refetch;
      return { status: r.status, statesError: r.statesError, tokenRejected: r.tokenRejected, states: r.stateByEntity.size };
    });
    await until(() => seen()["0"]?.status === "ready" && seen()["0"]?.states === 4);
    expect(seen()["0"]).toEqual({ status: "ready", statesError: false, tokenRejected: false, states: 4 });
    answers.states = () => json({ error: "boom" }, 502);
    refetch!();
    await until(() => seen()["0"]?.statesError === true);
    // The last reading is still worth showing: a surface words the failure, it does not blank.
    expect(seen()["0"]).toEqual({ status: "ready", statesError: true, tokenRejected: false, states: 4 });
  });

  test("a token Home Assistant refuses is tokenRejected, and statesError with it", async () => {
    answers.states = () => json({ error: "Home Assistant refused the token", code: HA_TOKEN_REJECTED }, 502);
    await mount((r) => ({ statesError: r.statesError, tokenRejected: r.tokenRejected }));
    await until(() => seen()["0"]?.tokenRejected === true);
    expect(seen()["0"]).toEqual({ statesError: true, tokenRejected: true });
  });

  test("a failed poll with Home Assistant not connected is neither", async () => {
    answers.settings = () => json({ value: null });
    answers.states = () => json({ error: "boom" }, 502);
    await mount((r) => ({ status: r.status, statesError: r.statesError, tokenRejected: r.tokenRejected }));
    await until(() => seen()["0"]?.status === "ready");
    expect(seen()["0"]).toEqual({ status: "ready", statesError: false, tokenRejected: false });
  });

  test("refetch asks the failed parts again", async () => {
    let fail = true;
    answers.rooms = () => (fail ? json({ error: "boom" }, 500) : json({ rooms: ROOMS }));
    let refetch: (() => void) | undefined;
    await mount((r) => {
      refetch = r.refetch;
      return r.status;
    });
    await until(() => seen()["0"] === "error");
    fail = false;
    refetch!();
    await until(() => seen()["0"] === "ready");
    expect(seen()["0"]).toBe("ready");
  });

  test("without Home Assistant connected it is ready, not connected, and asks for no states", async () => {
    answers.settings = () => json({ value: null });
    await mount((r) => ({ status: r.status, isConnected: r.isConnected, devices: r.byRoom.get("kitchen")?.length }));
    await until(() => seen()["0"]?.status === "ready");
    await dom.wait(100);
    expect(seen()["0"]).toEqual({ status: "ready", isConnected: false, devices: 3 });
    expect(familyStates).toBe(0);
  });

  test("three components calling the hook make one family-states request", async () => {
    await mount(
      (r) => r.status,
      (r) => r.status,
      (r) => r.stateByEntity.size,
    );
    await until(() => seen()["0"] === "ready" && seen()["1"] === "ready" && seen()["2"] === 4);
    expect(seen()).toEqual({ "0": "ready", "1": "ready", "2": 4 });
    expect(familyStates).toBe(1);
    const keys = client.getQueryCache().findAll({ queryKey: ["ha-states"] }).map((q) => JSON.stringify(q.queryKey));
    expect(keys).toEqual([JSON.stringify(["ha-states", FAMILY])]);
  });
});
