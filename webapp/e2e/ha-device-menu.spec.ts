import { test, expect } from "@playwright/test";
import { act, createElement, type ComponentProps } from "react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import en from "../messages/en.json";
import { useFamilyStore } from "../src/stores/family-store";
import { MENU_DOMAINS, roomsWithMenuItems, showsInMenu } from "../src/lib/ha-device-menu";
import { isHaConnected } from "../src/lib/ha-connection";
import { domRender, type DomRender } from "./helpers/dom-render";
import type { Family } from "../src/types/database";

/*
  The Home screen's device menu (the light-bulb button, components/
  floating-lights-fab.tsx), rendered for real against stubbed API answers.

  What it got wrong: a toggle or a slider whose call Home Assistant refused
  said nothing at all; "All off" sent one call per light, stopped at the first
  failure, and greyed out every room's button while it ran; the menu opened
  for an address saved without a token; and the "All" tab repeated the
  empty-room block for every empty room, and gave a room holding only a lock
  or a media player a heading with nothing under it.
*/

const FAMILY = "fam-ha-menu";
const failedWords = en.homeAutomation.controlFailed;
const emptyWords = en.homeAutomation.fab.emptyRoomTitle;

interface Call {
  domain: string;
  service: string;
  entity_id?: string | string[];
  service_data?: Record<string, unknown>;
}

const light = (id: string, state: "on" | "off", extra: Record<string, unknown> = {}) => ({
  entity_id: id,
  domain: id.split(".")[0],
  name: id,
  state,
  attributes: { friendly_name: id, supported_color_modes: ["brightness"], brightness: 128, ...extra },
  last_changed: "2026-12-07T10:00:00Z",
});

const ROOMS = [
  { id: "r-kitchen", name: "Kitchen", icon: "kitchen", color: null, position: 0 },
  { id: "r-hall", name: "Hall", icon: "home", color: null, position: 1 },
  { id: "r-garage", name: "Garage", icon: "garage", color: null, position: 2 },
  { id: "r-attic", name: "Attic", icon: "home", color: null, position: 3 },
  { id: "r-cellar", name: "Cellar", icon: "home", color: null, position: 4 },
];

const item = (id: string, entity_id: string, room_id: string, position = 0) => ({
  id,
  family_id: FAMILY,
  kind: "device",
  entity_id,
  name: entity_id,
  room_id,
  image_url: null,
  position,
});

const CATALOGUE = [
  item("c1", "light.kitchen_a", "r-kitchen", 0),
  item("c2", "light.kitchen_b", "r-kitchen", 1),
  item("c3", "switch.kettle", "r-kitchen", 2),
  item("c4", "light.hall", "r-hall", 0),
  // The garage holds only things the menu does not show.
  item("c5", "lock.garage_door", "r-garage", 0),
  item("c6", "media_player.garage_radio", "r-garage", 1),
  // Attic and cellar hold nothing at all.
];

const STATES = [
  light("light.kitchen_a", "on"),
  light("light.kitchen_b", "on"),
  { ...light("switch.kettle", "off"), attributes: { friendly_name: "Kettle" } },
  light("light.hall", "on"),
  { ...light("lock.garage_door", "off"), state: "locked", attributes: {} },
  { ...light("media_player.garage_radio", "off"), state: "idle", attributes: {} },
];

test.describe("the Home screen's device menu", () => {
  let dom: DomRender;
  let mounted = false;
  let calls: Call[];
  let serviceStatus: number;
  let holdServices: Promise<void> | null;
  let failures: string[];
  let settings: { url: string; access_token?: string };
  const realFetch = globalThis.fetch;
  const realError = toast.error;
  const intlProps: Omit<ComponentProps<typeof NextIntlClientProvider>, "children"> = {
    locale: "en",
    messages: en,
    timeZone: "UTC",
  };

  async function mount() {
    dom = await domRender();
    mounted = true;
    // Required only now, with a document present: Radix decides at load time
    // whether layout effects run, and without them its portal never mounts,
    // so the menu's sheet would never open. Another spec in this worker may
    // have loaded Radix (or a component on it) without a document already,
    // so those copies are dropped and loaded again here.
    for (const key of Object.keys(require.cache)) {
      if (/[\\/]@radix-ui[\\/]|[\\/]src[\\/]components[\\/]/.test(key)) delete require.cache[key];
    }
    const { FloatingLightsFab } = require("../src/components/floating-lights-fab") as typeof import("../src/components/floating-lights-fab");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await dom.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          NextIntlClientProvider,
          intlProps as ComponentProps<typeof NextIntlClientProvider>,
          createElement(FloatingLightsFab),
        ),
      ),
    );
    await dom.wait(50);
  }

  test.beforeEach(() => {
    calls = [];
    serviceStatus = 200;
    holdServices = null;
    failures = [];
    settings = { url: "http://ha.local:8123", access_token: "••••" };
    useFamilyStore.setState({ family: { id: FAMILY, name: "Test" } as Family });
    (toast as { error: unknown }).error = (message: unknown) => {
      failures.push(String(message));
      return 0;
    };
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const url = String(input);
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      if (url.startsWith("/api/settings")) return json({ value: settings });
      if (url.startsWith("/api/rooms")) return json({ rooms: ROOMS });
      if (url.startsWith("/api/catalogue")) return json({ items: CATALOGUE });
      if (url.startsWith("/api/homeassistant/states")) {
        const wanted = new URL(url, "http://x").searchParams.get("entity_ids")?.split(",") ?? [];
        return json({ entities: STATES.filter((s) => wanted.includes(s.entity_id)) });
      }
      if (url.startsWith("/api/homeassistant/services")) {
        calls.push(JSON.parse(String(init?.body)) as Call);
        if (holdServices) await holdServices;
        return serviceStatus === 200
          ? json({ success: true })
          : json({ error: `Service call failed: ${serviceStatus}` }, serviceStatus);
      }
      return json({ error: "not stubbed" }, 404);
    }) as typeof fetch;
  });

  test.afterEach(async () => {
    // Unmounted while the document is still there: Radix's focus scope
    // dispatches one last event a tick after its sheet goes.
    if (mounted) {
      await dom.render(null);
      await dom.wait(10);
      dom.close();
      mounted = false;
    }
    globalThis.fetch = realFetch;
    (toast as { error: unknown }).error = realError;
    useFamilyStore.setState({ family: null });
  });

  const click = (el: Element) => act(async () => void (el as HTMLElement).click());
  /** Lets time pass until `ready` holds, for at most two seconds. */
  const until = async (ready: () => boolean) => {
    for (let waited = 0; !ready() && waited < 2_000; waited += 25) await dom.wait(25);
  };
  const openMenu = async () => {
    const selector = `button[aria-label="${en.homeAutomation.fab.fabAria}"]`;
    await until(() => dom.document.querySelector(selector) !== null);
    const trigger = dom.document.querySelector<HTMLButtonElement>(selector);
    expect(trigger, "the menu's button is shown").not.toBeNull();
    await click(trigger!);
    // Open, and past the loading line: rooms, catalogue and states are in.
    await until(() => {
      const open = dom.document.getElementById("lights-control-panel");
      return !!open && !(open.textContent ?? "").includes(en.homeAutomation.fab.loading);
    });
  };
  const panel = () => dom.document.getElementById("lights-control-panel")!;
  const buttons = (text: string) =>
    Array.from(panel().querySelectorAll("button")).filter((b) => b.textContent?.trim() === text);
  const tab = (name: string) =>
    Array.from(panel().querySelectorAll("button")).find((b) => b.textContent?.trim() === name)!;

  test("B12: an address without a token is not connected, as on the room screen", async () => {
    settings = { url: "http://ha.local:8123" };
    await mount();
    expect(dom.document.querySelector(`button[aria-label="${en.homeAutomation.fab.fabAria}"]`)).toBeNull();
    expect(isHaConnected({ url: "http://ha" })).toBe(false);
    expect(isHaConnected({ url: "http://ha", access_token: "x" })).toBe(true);
  });

  test("B1: a light toggle Home Assistant refuses says so, and the switch keeps the real state", async () => {
    serviceStatus = 502;
    await mount();
    await openMenu();
    await click(tab("Kitchen"));
    await dom.wait(250);
    const toggle = panel().querySelector<HTMLButtonElement>('button[role="switch"][aria-label="light.kitchen_a"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await click(toggle);
    await dom.wait(50);
    expect(calls).toEqual([{ family_id: FAMILY, domain: "light", service: "turn_off", entity_id: "light.kitchen_a" }]);
    expect(failures).toEqual([failedWords]);
    expect(toggle.getAttribute("aria-checked"), "still on: that is what Home Assistant says").toBe("true");
  });

  test("B1: a switch toggle Home Assistant refuses says so", async () => {
    serviceStatus = 500;
    await mount();
    await openMenu();
    await click(tab("Kitchen"));
    await dom.wait(250);
    const toggle = panel().querySelector<HTMLButtonElement>('button[role="switch"][aria-label="switch.kettle"]')!;
    await click(toggle);
    await dom.wait(50);
    expect(calls.map((c) => c.service)).toEqual(["turn_on"]);
    expect(failures).toEqual([failedWords]);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  test("B2: All off is one call with every light, and only that room's button waits", async () => {
    let release!: () => void;
    holdServices = new Promise<void>((resolve) => (release = resolve));
    await mount();
    await openMenu();
    const allOff = buttons(en.homeAutomation.fab.allOff);
    expect(allOff, "Kitchen and Hall have lights on").toHaveLength(2);
    const [kitchen, hall] = allOff;
    await click(kitchen);
    await dom.wait(20);
    expect(calls).toEqual([
      { family_id: FAMILY, domain: "light", service: "turn_off", entity_id: ["light.kitchen_a", "light.kitchen_b"] },
    ]);
    expect(kitchen.disabled, "the kitchen's button waits for its call").toBe(true);
    expect(hall.disabled, "the hall's button is not the kitchen's").toBe(false);
    release();
    await dom.wait(50);
    expect(kitchen.disabled).toBe(false);
    expect(failures).toEqual([]);
  });

  test("B2: a refused All off says so", async () => {
    serviceStatus = 502;
    await mount();
    await openMenu();
    await click(buttons(en.homeAutomation.fab.allOff)[1]);
    await dom.wait(50);
    expect(calls).toEqual([{ family_id: FAMILY, domain: "light", service: "turn_off", entity_id: ["light.hall"] }]);
    expect(failures).toEqual([failedWords]);
  });

  test("B5: the All tab lists rooms with something to show, and no empty blocks", async () => {
    await mount();
    await openMenu();
    const text = panel().textContent ?? "";
    expect(text).toContain("Kitchen");
    expect(text).toContain("Hall");
    // Tabs carry every room's name, so count headings in the content only.
    const content = panel().querySelector(".py-4")!;
    const contentText = content.textContent ?? "";
    for (const name of ["Garage", "Attic", "Cellar"]) expect(contentText, name).not.toContain(name);
    expect(contentText).not.toContain(emptyWords);
  });

  test("B5: one shared empty message when no room has anything the menu shows", async () => {
    const realCatalogue = CATALOGUE.splice(0, CATALOGUE.length);
    CATALOGUE.push(item("c9", "lock.front", "r-hall"));
    try {
      await mount();
      // No light anywhere and no dashboard light cards: the menu still opens
      // for the rooms, and says once that there is nothing in them.
      await openMenu();
      const content = panel().querySelector(".py-4")!;
      expect((content.textContent ?? "").split(emptyWords).length - 1).toBe(1);
    } finally {
      CATALOGUE.splice(0, CATALOGUE.length, ...realCatalogue);
    }
  });

  test("B5: which rooms the menu lists, as a rule", () => {
    expect([...MENU_DOMAINS].sort()).toEqual(["binary_sensor", "input_boolean", "light", "sensor", "switch"]);
    expect(showsInMenu("lock.front")).toBe(false);
    expect(showsInMenu("sensor.temp")).toBe(true);
    const byRoom = new Map([
      ["a", [{ entity_id: "lock.x" }]],
      ["b", [{ entity_id: "light.y" }, { entity_id: "scene.z" }]],
    ]);
    expect(roomsWithMenuItems([{ id: "a" }, { id: "b" }, { id: "c" }], byRoom).map((r) => r.id)).toEqual(["b"]);
  });
});
