import { test, expect } from "@playwright/test";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider, environmentManager, focusManager } from "@tanstack/react-query";
import { NextRequest } from "next/server";
import { toast } from "sonner";
import { WebSocketServer } from "ws";
import type { AddressInfo } from "node:net";
import en from "../messages/en.json";
import { hasServiceKey } from "./helpers/service-key";
import { allowNewFamilies, lanPeer } from "./helpers/test-peer";
import { domRender, type DomRender } from "./helpers/dom-render";
import { createAdminClient } from "../src/lib/db/server";
import { SESSION_COOKIE } from "../src/lib/session";
import { POST as createFamily } from "../src/app/api/session/create/route";
import { POST as addItem } from "../src/app/api/catalogue/route";
import { GET as propose, POST as applyImport } from "../src/app/api/catalogue/import-rooms/route";
import { proposalFailure, proposeRoomImport, roomKey, type RegistryFetch } from "../src/lib/ha/area-registry";
import { useFamilyStore } from "../src/stores/family-store";
import type { Family } from "../src/types/database";

/*
  Importing rooms from Home Assistant's areas: a proposal first, a confirm
  step second. Three layers: the proposal from stubbed registries, the routes
  in process against a real database and a fake Home Assistant socket (skipped
  without a stack), and the dialog rendered for real against stubbed answers.
*/

const AREAS = [
  { area_id: "kitchen", name: "küche" },
  { area_id: "hall", name: "Hall" },
  { area_id: "garden", name: "Garden" },
];
const DEVICES = [
  { id: "dev-kettle", area_id: "kitchen" },
  { id: "dev-lamp", area_id: "hall" },
];
const ENTITIES = [
  // own area beats the device's
  { entity_id: "light.lamp", device_id: "dev-lamp", area_id: "garden" },
  // no area of its own: the device's
  { entity_id: "switch.kettle", device_id: "dev-kettle", area_id: null },
  { entity_id: "light.hall_spots", device_id: null, area_id: "hall" },
  { entity_id: "light.has_room", device_id: null, area_id: "hall" },
];

const registries: Record<string, unknown> = {
  "config/area_registry/list": AREAS,
  "config/device_registry/list": DEVICES,
  "config/entity_registry/list": ENTITIES,
};
const stubFetch: RegistryFetch = async (_b, _t, type) => registries[type];
const connect = async () => ({ base: new URL("http://ha.local:8123"), token: "t" });

test.describe("the proposal", () => {
  const items = [
    { id: "i-lamp", name: "Lamp", entity_id: "light.lamp" },
    { id: "i-kettle", name: "Kettle", entity_id: "switch.kettle" },
    { id: "i-spots", name: "Hall spots", entity_id: "light.hall_spots" },
  ];
  const run = (rooms: Array<{ id: string; name: string }> = []) =>
    proposeRoomImport("fam", { connect, fetchRegistry: stubFetch, loadItems: async () => items, loadRooms: async () => rooms });

  test("an entity's own area beats its device's; the device's area is used when it has none", async () => {
    const p = await run();
    const by = (id: string) => p.rooms.find((r) => r.areaId === id)!;
    expect(by("garden").assign).toEqual([{ catalogueItemId: "i-lamp", title: "Lamp" }]);
    expect(by("hall").assign.map((a) => a.catalogueItemId)).toEqual(["i-spots"]);
    expect(by("kitchen").assign).toEqual([{ catalogueItemId: "i-kettle", title: "Kettle" }]);
  });

  test("an existing room matches by trimmed, any-case name and is not renamed", async () => {
    const p = await run([{ id: "r-1", name: "  Küche " }]);
    const kitchen = p.rooms.find((r) => r.areaId === "kitchen")!;
    expect(kitchen.existingRoomId).toBe("r-1");
    expect(kitchen.name).toBe("küche");
    expect(p.rooms.find((r) => r.areaId === "hall")!.existingRoomId).toBeUndefined();
  });

  test("room names are compared trimmed, with runs of whitespace as one space, in any case", () => {
    expect(roomKey("  Living \t  Room ")).toBe("living room");
    expect(roomKey("living room")).toBe(roomKey("Living  Room"));
  });

  test("an existing room with doubled spaces is matched by the area's single-spaced name", async () => {
    const p = await proposeRoomImport("fam", {
      connect,
      fetchRegistry: async (_b, _t, type) =>
        type === "config/area_registry/list" ? [{ area_id: "living", name: "living room" }] : [],
      loadItems: async () => [],
      loadRooms: async () => [{ id: "r-living", name: "Living  Room" }],
    });
    expect(p.rooms).toEqual([{ areaId: "living", name: "living room", existingRoomId: "r-living", assign: [] }]);
  });

  test("a database failure while reading the catalogue or the rooms is import_failed, not ha_unreachable, and logs the class only", async () => {
    const logged: unknown[][] = [];
    const realError = console.error;
    console.error = (...args: unknown[]) => void logged.push(args);
    try {
      for (const broken of ["items", "rooms"] as const) {
        const fail = async () => {
          const err = new Error("relation catalogue_items: SECRET-DB-DETAIL");
          err.name = "PostgrestError";
          throw err;
        };
        const err = await proposeRoomImport("fam", {
          connect,
          fetchRegistry: stubFetch,
          loadItems: broken === "items" ? fail : async () => [],
          loadRooms: broken === "rooms" ? fail : async () => [],
        }).catch((e: unknown) => e);
        expect(proposalFailure(err), broken).toEqual({ status: 500, error: "import_failed" });
      }
    } finally {
      console.error = realError;
    }
    expect(logged.length, "the failure is logged").toBeGreaterThan(0);
    const text = JSON.stringify(logged.flat().map(String));
    expect(text).toContain("PostgrestError");
    expect(text).not.toContain("SECRET-DB-DETAIL");
  });

  test("each failure has its own answer", async () => {
    const notConnected = await proposeRoomImport("fam", { connect: async () => null }).catch((e: unknown) => e);
    expect(proposalFailure(notConnected)).toEqual({ status: 409, error: "ha_not_connected" });
    const unreachable = await proposeRoomImport("fam", { connect, fetchRegistry: async () => "nope" }).catch((e: unknown) => e);
    expect(proposalFailure(unreachable)).toEqual({ status: 502, error: "ha_unreachable" });
    expect(proposalFailure(new Error("anything else"))).toEqual({ status: 500, error: "import_failed" });
  });

  test("an area with no candidate devices is listed with an empty assign", async () => {
    registries["config/entity_registry/list"] = [];
    try {
      const p = await run();
      expect(p.rooms.map((r) => [r.areaId, r.assign])).toEqual([["kitchen", []], ["hall", []], ["garden", []]]);
      expect(p.unassignedAreas).toBe(3);
    } finally {
      registries["config/entity_registry/list"] = ENTITIES;
    }
  });

  test("a proposal opens one socket to Home Assistant, not one per registry", async () => {
    let connections = 0;
    const asked: string[] = [];
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (socket) => {
      connections++;
      socket.send(JSON.stringify({ type: "auth_required" }));
      socket.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "auth") return void socket.send(JSON.stringify({ type: "auth_ok" }));
        asked.push(msg.type);
        // Answered in reverse of the order asked would be legal too: the id says which is which.
        socket.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: registries[msg.type] ?? [] }));
      });
    });
    await new Promise((r) => server.once("listening", r));
    try {
      const base = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      const p = await proposeRoomImport("fam", {
        connect: async () => ({ base, token: "t" }),
        loadItems: async () => items,
        loadRooms: async () => [],
      });
      expect(connections, "one socket").toBe(1);
      expect([...asked].sort()).toEqual(Object.keys(registries).sort());
      expect(p.rooms.map((r) => [r.areaId, r.assign.length])).toEqual([["kitchen", 1], ["hall", 1], ["garden", 1]]);
    } finally {
      server.close();
    }
  });

  test("the three registries are asked for together, and a failure is not an empty proposal", async () => {
    const asked: string[] = [];
    await proposeRoomImport("fam", {
      connect,
      fetchRegistry: async (_b, _t, type) => (asked.push(type), registries[type]),
      loadItems: async () => [],
      loadRooms: async () => [],
    });
    expect(asked.sort()).toEqual(Object.keys(registries).sort());
    await expect(
      proposeRoomImport("fam", { connect, fetchRegistry: async () => "nope", loadItems: async () => [], loadRooms: async () => [] }),
    ).rejects.toMatchObject({ name: "HaUnreachableError" });
  });
});

const HAS_STACK = hasServiceKey() && !!(process.env.POSTGREST_URL || process.env.SUPABASE_URL);

test.describe("the routes", () => {
  test.skip(!HAS_STACK, "needs KINBOARD_SERVICE_ROLE_KEY and POSTGREST_URL for a running stack");
  allowNewFamilies();
  test.describe.configure({ mode: "serial" });

  const P = `claude-areaimp-${Date.now()}`;
  interface Screen {
    family: string;
    cookie: string;
  }
  let db: any;
  let home: Screen;
  let other: Screen;
  const made: string[] = [];
  const ids: Record<string, string> = {};
  let foreign = "";
  let server: WebSocketServer;
  /** What the fake Home Assistant does next: answer, or hang up. */
  let behaviour: "answer" | "hangup" = "answer";
  let errors: unknown[][] = [];
  const realError = console.error;

  function req(path: string, init: { method?: string; body?: unknown; cookie?: string } = {}): NextRequest {
    return new NextRequest(`http://localhost:3000${path}`, {
      method: init.method ?? "GET",
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      headers: {
        "content-type": "application/json",
        ...lanPeer("10.97"),
        ...(init.cookie ? { cookie: `${SESSION_COOKIE}=${init.cookie}` } : {}),
      },
    });
  }
  const get = (who: Screen) => propose(req(`/api/catalogue/import-rooms?family_id=${who.family}`, { cookie: who.cookie }));
  const post = (who: Screen, rooms: unknown) =>
    applyImport(req("/api/catalogue/import-rooms", { method: "POST", cookie: who.cookie, body: { family_id: who.family, rooms } }));
  async function screen(name: string): Promise<Screen> {
    const res = await createFamily(req("/api/session/create", { method: "POST", body: { familyName: name, deviceName: name, hardwareId: name } }));
    const json = await res.json();
    if (json.family?.id) made.push(json.family.id);
    expect(res.status, JSON.stringify(json)).toBe(200);
    return { family: json.family.id, cookie: res.cookies.get(SESSION_COOKIE)!.value };
  }
  async function add(who: Screen, entity: string) {
    const res = await addItem(
      req("/api/catalogue", { method: "POST", cookie: who.cookie, body: { family_id: who.family, kind: "ha_entity", entity_id: entity, name: entity } }),
    );
    expect(res.status, await res.clone().text()).toBe(201);
    return (await res.json()).item.id as string;
  }
  const roomOf = async (id: string) => (await db.from("catalogue_items").select("room_id").eq("id", id).single()).data.room_id;
  const roomsOf = async (who: Screen) => (await db.from("rooms").select("id, name").eq("family_id", who.family)).data as Array<{ id: string; name: string }>;

  test.beforeAll(async () => {
    test.setTimeout(60_000);
    db = createAdminClient();
    server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (socket) => {
      if (behaviour === "hangup") return void socket.terminate();
      socket.send(JSON.stringify({ type: "auth_required" }));
      socket.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "auth") return void socket.send(JSON.stringify({ type: "auth_ok" }));
        socket.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: registries[msg.type] ?? [] }));
      });
    });
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    home = await screen(`${P}-home`);
    other = await screen(`${P}-other`);
    await db.from("settings").insert({ family_id: home.family, key: "home_assistant", value: { url, access_token: "SECRET-TOKEN-123" } });
    for (const e of ["light.lamp", "switch.kettle", "light.hall_spots", "light.has_room"]) ids[e] = await add(home, e);
    foreign = await add(other, "light.lamp");
    const room = (await db.from("rooms").insert({ family_id: home.family, name: "Occupied" }).select("id").single()).data.id;
    await db.from("catalogue_items").update({ room_id: room }).eq("id", ids["light.has_room"]);
  });

  test.afterAll(async () => {
    console.error = realError;
    server?.close();
    if (!db) return;
    try {
      if (made.length) await db.from("families").delete().in("id", made);
    } finally {
      await db.from("devices").delete().like("hardware_id", `${P}-%`);
    }
  });

  test.beforeEach(() => {
    behaviour = "answer";
    errors = [];
    console.error = (...args: unknown[]) => void errors.push(args);
  });
  test.afterEach(() => {
    console.error = realError;
  });

  test("GET proposes and writes nothing; a row that has a room is not proposed", async () => {
    const before = await roomsOf(home);
    const res = await get(home);
    expect(res.status, await res.clone().text()).toBe(200);
    const body = await res.json();
    const all = body.rooms.flatMap((r: any) => r.assign.map((a: any) => a.catalogueItemId));
    expect(all.sort()).toEqual([ids["light.lamp"], ids["switch.kettle"], ids["light.hall_spots"]].sort());
    expect(all).not.toContain(ids["light.has_room"]);
    expect(await roomsOf(home)).toEqual(before);
    expect(await roomOf(ids["light.lamp"])).toBeNull();
  });

  test("a family without Home Assistant gets 409 ha_not_connected", async () => {
    const res = await get(other);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "ha_not_connected" });
  });

  test("a socket failure is 502 ha_unreachable and logs nothing of Home Assistant's", async () => {
    behaviour = "hangup";
    const res = await get(home);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "ha_unreachable" });
    expect(errors.length, "the failure is logged").toBeGreaterThan(0);
    const logged = JSON.stringify(errors.flat().map(String));
    expect(logged).not.toContain("SECRET-TOKEN-123");
    expect(logged).not.toMatch(/closed the connection|did not answer|ECONN/i);
  });

  test("a request with no session is refused, for both verbs", async () => {
    expect((await propose(req(`/api/catalogue/import-rooms?family_id=${home.family}`))).status).toBe(401);
    expect((await applyImport(req("/api/catalogue/import-rooms", { method: "POST", body: { family_id: home.family, rooms: [] } }))).status).toBe(401);
  });

  test("POST validates names: empty and over 80 are 400, and nothing is written", async () => {
    for (const name of ["   ", "x".repeat(81)]) {
      const res = await post(home, [{ areaId: "a", name, include: true, assign: [] }]);
      expect(res.status).toBe(400);
    }
    expect((await roomsOf(home)).map((r) => r.name)).toEqual(["Occupied"]);
  });

  test("POST refuses an item that has a room, and another family's; the rest is applied with the edited name", async () => {
    const res = await post(home, [
      { areaId: "garden", name: "  Back   garden ", include: true, assign: [ids["light.lamp"], ids["light.has_room"], foreign] },
      { areaId: "hall", name: "Hall", include: false, assign: [ids["light.hall_spots"]] },
    ]);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({ createdRooms: 1, assigned: 1, skipped: 2 });
    const garden = (await roomsOf(home)).find((r) => r.name === "Back garden")!;
    expect(garden, "the edited name, tidied").toBeTruthy();
    expect(await roomOf(ids["light.lamp"])).toBe(garden.id);
    expect(await roomOf(ids["light.has_room"]), "keeps its room").not.toBe(garden.id);
    expect(await roomOf(foreign), "another family's row is untouched").toBeNull();
    expect(await roomOf(ids["light.hall_spots"]), "an unticked room moves nothing").toBeNull();
    expect((await roomsOf(home)).some((r) => r.name === "Hall")).toBe(false);
  });

  test("an existing room is found by name, not duplicated or renamed; a second POST places nothing more", async () => {
    const rooms = [{ areaId: "x", name: "OCCUPIED", include: true, assign: [ids["switch.kettle"]] }];
    const res = await post(home, rooms);
    expect(await res.json()).toEqual({ createdRooms: 0, assigned: 1, skipped: 0 });
    const occupied = (await roomsOf(home)).filter((r) => r.name.toLowerCase() === "occupied");
    expect(occupied.map((r) => r.name)).toEqual(["Occupied"]);
    expect(await roomOf(ids["switch.kettle"])).toBe(occupied[0].id);
    expect(await (await post(home, rooms)).json()).toEqual({ createdRooms: 0, assigned: 0, skipped: 1 });
  });

  test("a room with doubled spaces is found by the single-spaced name: no second room", async () => {
    const living = (await db.from("rooms").insert({ family_id: home.family, name: "Living  Room" }).select("id").single()).data.id;
    const res = await post(home, [{ areaId: "living", name: "living room", include: true, assign: [ids["light.hall_spots"]] }]);
    expect(await res.json()).toEqual({ createdRooms: 0, assigned: 1, skipped: 0 });
    const matching = (await roomsOf(home)).filter((r) => roomKey(r.name) === "living room");
    expect(matching.map((r) => r.name)).toEqual(["Living  Room"]);
    expect(await roomOf(ids["light.hall_spots"])).toBe(living);
  });
});

/* The dialog */

const FAMILY = "fam-import-dialog";
const PROPOSAL = {
  rooms: [
    { areaId: "kitchen", name: "Kitchen", existingRoomId: "r-k", assign: [{ catalogueItemId: "c1", title: "Kettle" }] },
    { areaId: "hall", name: "Hall", assign: [{ catalogueItemId: "c2", title: "Hall spots" }, { catalogueItemId: "c3", title: "Lamp" }] },
    { areaId: "garden", name: "Garden", assign: [] },
  ],
  unassignedAreas: 1,
};

test.describe("the dialog", () => {
  let dom: DomRender;
  let mounted = false;
  let posts: Array<{ url: string; body: any }>;
  let getStatus: number;
  let postStatus: number;
  let success: string[];
  let skipped: number;
  let gets: number;
  /** While set, a GET waits for it: a proposal that is still being read. */
  let hold: Promise<void> | null;
  let proposal: typeof PROPOSAL;
  let client: QueryClient;
  const realFetch = globalThis.fetch;
  const realSuccess = toast.success;
  const intlProps: Omit<ComponentProps<typeof NextIntlClientProvider>, "children"> = { locale: "en", messages: en, timeZone: "UTC" };
  let closed = 0;

  const click = (el: Element) => act(async () => void (el as HTMLElement).click());
  const until = async (ready: () => boolean) => {
    for (let waited = 0; !ready() && waited < 2_000; waited += 25) await dom.wait(25);
  };
  const dialog = () => dom.document.querySelector<HTMLElement>('[role="dialog"]');
  const button = (text: string) =>
    Array.from(dialog()?.querySelectorAll("button") ?? []).find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
  const nameInput = (area: string) => dialog()!.querySelector<HTMLInputElement>(`li[data-area="${area}"] input`)!;
  const switchOf = (area: string) => dialog()!.querySelector<HTMLElement>(`li[data-area="${area}"] button[role="switch"]`)!;

  async function mount() {
    dom = await domRender();
    mounted = true;
    const proto = dom.window.Element.prototype as unknown as Record<string, unknown>;
    proto.scrollIntoView = () => {};
    proto.hasPointerCapture = () => false;
    proto.releasePointerCapture = () => {};
    for (const key of Object.keys(require.cache)) {
      if (/[\\/]@radix-ui[\\/]|[\\/]src[\\/](components|app)[\\/]/.test(key)) delete require.cache[key];
    }
    const { ImportRoomsDialog } = require("../src/components/settings/import-rooms-dialog") as {
      ImportRoomsDialog: (p: { open: boolean; onOpenChange: (o: boolean) => void }) => ReactNode;
    };
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await dom.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          NextIntlClientProvider,
          intlProps as ComponentProps<typeof NextIntlClientProvider>,
          createElement(ImportRoomsDialog, { open: true, onOpenChange: (o: boolean) => void (o || closed++) }),
        ),
      ),
    );
    await until(() => dialog()?.querySelector("li") !== null && dialog() !== null);
  }

  test.beforeEach(() => {
    posts = [];
    getStatus = 200;
    postStatus = 200;
    success = [];
    skipped = 0;
    gets = 0;
    hold = null;
    proposal = PROPOSAL;
    closed = 0;
    useFamilyStore.setState({ family: { id: FAMILY, name: "T" } as Family });
    (toast as { success: unknown }).success = (m: unknown) => (success.push(String(m)), 0);
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const json = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
      if (String(input).startsWith("/api/catalogue/import-rooms")) {
        if (init?.method === "POST") {
          posts.push({ url: String(input), body: JSON.parse(String(init.body)) });
          return postStatus === 200 ? json({ createdRooms: 2, assigned: 3, skipped }) : json({ error: "import_failed" }, postStatus);
        }
        gets++;
        if (hold) await hold;
        if (getStatus === 200) return json(proposal);
        return json({ error: getStatus === 409 ? "ha_not_connected" : getStatus === 500 ? "import_failed" : "ha_unreachable" }, getStatus);
      }
      return json({}, 404);
    }) as typeof fetch;
  });
  test.afterEach(async () => {
    if (mounted) {
      await dom.render(null);
      await dom.wait(10);
      dom.close();
      mounted = false;
    }
    globalThis.fetch = realFetch;
    (toast as { success: unknown }).success = realSuccess;
    useFamilyStore.setState({ family: null });
  });

  test("it shows each area with its devices and changes nothing until Import is pressed", async () => {
    await mount();
    expect(nameInput("hall").value).toBe("Hall");
    expect(nameInput("kitchen"), "an existing room is not renamed: it is text, not a field").toBeNull();
    expect(dialog()!.querySelector('li[data-area="kitchen"] [data-room-name]')!.textContent).toBe("Kitchen");
    expect(dialog()!.textContent).toContain("Hall spots, Lamp");
    expect(dialog()!.textContent).toContain(en.catalogue.importExisting);
    expect(switchOf("garden").getAttribute("aria-checked"), "a new empty room is listed, on").toBe("true");
    expect(posts).toEqual([]);
    await click(button(en.common.cancel)!);
    expect(posts, "Cancel writes nothing").toEqual([]);
    expect(closed).toBe(1);
  });

  test("Import sends every room with its edited name and the devices that move", async () => {
    await mount();
    await act(async () => void (await dom.type(nameInput("hall"), "Hallway")));
    await click(switchOf("garden"));
    await click(button(en.catalogue.importAction)!);
    await until(() => posts.length > 0);
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({
      family_id: FAMILY,
      rooms: [
        { areaId: "kitchen", name: "Kitchen", include: true, assign: ["c1"] },
        { areaId: "hall", name: "Hallway", include: true, assign: ["c2", "c3"] },
        { areaId: "garden", name: "Garden", include: false, assign: [] },
      ],
    });
    await until(() => closed > 0);
    expect(success).toEqual(["2 new rooms, 3 devices placed"]);
  });

  test("devices that had a room by the time Import was pressed are counted in the toast", async () => {
    skipped = 1;
    await mount();
    await click(button(en.catalogue.importAction)!);
    await until(() => success.length > 0);
    expect(success).toEqual(["2 new rooms, 3 devices placed, 1 already had a room"]);
  });

  test("the proposal is not read again when the window gets focus", async () => {
    // As in a browser: react-query ignores focus where it thinks it is on a server.
    environmentManager.setIsServer(() => false);
    try {
      await mount();
      expect(gets).toBe(1);
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await dom.wait(150);
      expect(gets).toBe(1);
    } finally {
      focusManager.setFocused(undefined);
      environmentManager.setIsServer(() => typeof window === "undefined" || "Deno" in globalThis);
    }
  });

  test("a new area in a fresh proposal is shown without losing what was typed", async () => {
    await mount();
    await act(async () => void (await dom.type(nameInput("hall"), "Hallway")));
    proposal = { ...PROPOSAL, rooms: [...PROPOSAL.rooms, { areaId: "attic", name: "Attic", assign: [{ catalogueItemId: "c9", title: "Attic light" }] }] };
    await act(async () => void (await client.refetchQueries()));
    await until(() => dialog()?.querySelector('li[data-area="attic"]') != null);
    expect(nameInput("attic").value).toBe("Attic");
    expect(nameInput("hall").value, "the edit is kept").toBe("Hallway");
    await click(button(en.catalogue.importAction)!);
    await until(() => posts.length > 0);
    expect(posts[0].body.rooms.map((r: { areaId: string; name: string }) => [r.areaId, r.name])).toEqual([
      ["kitchen", "Kitchen"],
      ["hall", "Hallway"],
      ["garden", "Garden"],
      ["attic", "Attic"],
    ]);
  });

  test("a failure reading the family's own rooms says so, apart from Home Assistant not answering", async () => {
    getStatus = 500;
    await mount();
    await until(() => dialog()!.textContent!.includes(en.catalogue.importReadFailed));
    expect(dialog()!.textContent).toContain(en.catalogue.importReadFailed);
    expect(dialog()!.textContent).not.toContain(en.catalogue.importUnreachable);
    expect(button(en.catalogue.importRetry)).toBeTruthy();
  });

  test("an empty name disables Import until it is filled in or the room is switched off", async () => {
    await mount();
    await act(async () => void (await dom.type(nameInput("hall"), "  ")));
    expect(button(en.catalogue.importAction)!.disabled).toBe(true);
    expect(dialog()!.textContent).toContain(en.catalogue.importNameRequired);
    await click(button(en.catalogue.importAction)!);
    expect(posts).toEqual([]);
    await click(switchOf("hall"));
    expect(button(en.catalogue.importAction)!.disabled).toBe(false);
  });

  test("a failed import says so and keeps the dialog open", async () => {
    postStatus = 500;
    await mount();
    await click(button(en.catalogue.importAction)!);
    await until(() => dialog()!.textContent!.includes(en.catalogue.importFailed));
    expect(dialog()!.textContent).toContain(en.catalogue.importFailed);
    expect(closed).toBe(0);
  });

  test("Home Assistant not connected, and not answering, are told apart", async () => {
    getStatus = 409;
    await mount();
    await until(() => dialog()!.textContent!.includes(en.catalogue.importNotConnected));
    expect(dialog()!.textContent).toContain(en.catalogue.importNotConnected);
    expect(button(en.catalogue.importAction)).toBeUndefined();
  });
  test("Retry shows it is working, then the result", async () => {
    getStatus = 502;
    await mount();
    await until(() => button(en.catalogue.importRetry) !== undefined);
    expect(button(en.catalogue.importRetry)!.disabled).toBe(false);
    let release!: () => void;
    hold = new Promise<void>((r) => (release = r));
    getStatus = 200;
    await click(button(en.catalogue.importRetry)!);
    await until(() => dialog()!.textContent!.includes(en.catalogue.importLoading));
    expect(dialog()!.textContent, "the old failure gives way to the loading line").toContain(en.catalogue.importLoading);
    expect(dialog()!.textContent).not.toContain(en.catalogue.importUnreachable);
    expect(button(en.catalogue.importRetry), "no second Retry to press while it asks").toBeUndefined();
    expect(dialog()!.querySelector("svg.animate-spin"), "a spinner").not.toBeNull();
    expect(gets).toBe(2);
    release();
    await until(() => dialog()!.querySelector("li") !== null);
    expect(dialog()!.querySelector('li[data-area="hall"]'), "the result is the proposal").not.toBeNull();
  });
  test("Retry that fails again says so again, after the loading line", async () => {
    getStatus = 502;
    await mount();
    await until(() => button(en.catalogue.importRetry) !== undefined);
    let release!: () => void;
    hold = new Promise<void>((r) => (release = r));
    await click(button(en.catalogue.importRetry)!);
    await until(() => dialog()!.textContent!.includes(en.catalogue.importLoading));
    expect(dialog()!.textContent).not.toContain(en.catalogue.importUnreachable);
    release();
    await until(() => dialog()!.textContent!.includes(en.catalogue.importUnreachable));
    expect(dialog()!.textContent).toContain(en.catalogue.importUnreachable);
    expect(button(en.catalogue.importRetry)).toBeTruthy();
  });

  test("a list that goes on below the dialog's edge shows a cue, and not at the end", async () => {
    await mount();
    const list = dialog()!.querySelector<HTMLElement>("[data-import-list]")!;
    const set = (scrollHeight: number, scrollTop: number) => {
      Object.defineProperty(list, "scrollHeight", { configurable: true, value: scrollHeight });
      Object.defineProperty(list, "clientHeight", { configurable: true, value: 300 });
      Object.defineProperty(list, "scrollTop", { configurable: true, writable: true, value: scrollTop });
    };
    const cue = () => dialog()!.querySelector("[data-import-scroll-cue]");
    expect(cue(), "everything fits: no cue").toBeNull();
    set(900, 0);
    await act(async () => void list.dispatchEvent(new dom.window.Event("scroll")));
    expect(cue(), "more below: a cue").not.toBeNull();
    set(900, 600);
    await act(async () => void list.dispatchEvent(new dom.window.Event("scroll")));
    expect(cue(), "at the end: gone").toBeNull();
  });

  test("an unreachable Home Assistant offers a retry", async () => {
    getStatus = 502;
    await mount();
    await until(() => dialog()!.textContent!.includes(en.catalogue.importUnreachable));
    expect(dialog()!.textContent).toContain(en.catalogue.importUnreachable);
    expect(button(en.catalogue.importRetry)).toBeTruthy();
  });
});
