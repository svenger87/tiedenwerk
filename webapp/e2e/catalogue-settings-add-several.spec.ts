import { test, expect } from "@playwright/test";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { toast } from "sonner";
import en from "../messages/en.json";
import { useFamilyStore } from "../src/stores/family-store";
import { domRender, type DomRender } from "./helpers/dom-render";
import type { Family } from "../src/types/database";

/*
  Settings → Things in your house, rendered for real against stubbed API
  answers: the star that puts a device on the favourites, the tick that puts
  a switch into its room's "All off", and adding several devices at once
  straight into a room — one POST each, because the API takes one row.
*/

const FAMILY = "fam-catalogue-settings";
const ROOMS = [
  { id: "r-kitchen", name: "Kitchen", icon: "kitchen", color: null, position: 0 },
  { id: "r-hall", name: "Hall", icon: "home", color: null, position: 1 },
];

interface Row {
  id: string;
  family_id: string;
  kind: "ha_entity";
  entity_id: string;
  builtin_key: null;
  name: string;
  room: null;
  room_id: string | null;
  image_url: null;
  position: number;
  favourite: boolean;
  favourite_position: number | null;
  all_off: boolean;
}

const row = (id: string, entity_id: string, name: string, room_id: string | null): Row => ({
  id,
  family_id: FAMILY,
  kind: "ha_entity",
  entity_id,
  builtin_key: null,
  name,
  room: null,
  room_id,
  image_url: null,
  position: 0,
  favourite: false,
  favourite_position: null,
  all_off: false,
});

const entity = (entity_id: string, friendly_name: string) => ({
  entity_id,
  state: "off",
  attributes: { friendly_name },
  last_changed: "2026-12-07T10:00:00Z",
});

const HA_ENTITIES = [
  entity("light.hall", "Hall light"),
  entity("switch.freezer_plug", "Freezer plug"),
  entity("light.kitchen_spots", "Kitchen spots"),
  entity("switch.kettle", "Kettle"),
  entity("light.porch", "Porch"),
];

interface Request {
  method: string;
  url: string;
  body: Record<string, unknown> | null;
}

test.describe("settings: things in your house", () => {
  let dom: DomRender;
  let mounted = false;
  let catalogue: Row[];
  let requests: Request[];
  let refuse: Set<string>;
  let failures: string[];
  const realFetch = globalThis.fetch;
  const realError = toast.error;
  const intlProps: Omit<ComponentProps<typeof NextIntlClientProvider>, "children"> = {
    locale: "en",
    messages: en,
    timeZone: "UTC",
  };
  const router = {
    back() {},
    forward() {},
    refresh() {},
    push() {},
    replace() {},
    prefetch() {},
    hmrRefresh() {},
  };

  async function mount() {
    dom = await domRender();
    mounted = true;
    const proto = dom.window.Element.prototype as unknown as Record<string, unknown>;
    // Radix's select scrolls its chosen item into view and captures the pointer.
    proto.scrollIntoView = () => {};
    proto.hasPointerCapture = () => false;
    proto.releasePointerCapture = () => {};
    // Loaded only now, with a document present (see ha-device-menu.spec.ts).
    for (const key of Object.keys(require.cache)) {
      if (/[\\/]@radix-ui[\\/]|[\\/]src[\\/](components|app)[\\/]/.test(key)) delete require.cache[key];
    }
    const Page = (require("../src/app/settings/catalogue/page") as { default: () => ReactNode }).default;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await dom.render(
      createElement(
        AppRouterContext.Provider,
        { value: router as never },
        createElement(
          PathnameContext.Provider,
          { value: "/settings/catalogue" },
          createElement(
            QueryClientProvider,
            { client },
            createElement(
              NextIntlClientProvider,
              intlProps as ComponentProps<typeof NextIntlClientProvider>,
              createElement(Page),
            ),
          ),
        ),
      ),
    );
    await until(() => dom.document.body.textContent?.includes("Hall light") ?? false);
  }

  test.beforeEach(() => {
    catalogue = [
      row("c1", "light.hall", "Hall light", "r-hall"),
      row("c2", "switch.freezer_plug", "Freezer plug", "r-kitchen"),
    ];
    requests = [];
    refuse = new Set();
    failures = [];
    useFamilyStore.setState({ family: { id: FAMILY, name: "Test" } as Family });
    (toast as { error: unknown }).error = (message: unknown) => {
      failures.push(String(message));
      return 0;
    };
    let next = 10;
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      const json = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
      if (method !== "GET") requests.push({ method, url, body });
      if (url.startsWith("/api/settings")) {
        return json({ value: { url: "http://ha.local:8123", access_token: "••••" } });
      }
      if (url.startsWith("/api/rooms")) return json({ rooms: ROOMS });
      if (url.startsWith("/api/homeassistant/states")) return json({ entities: HA_ENTITIES });
      if (url.startsWith("/api/homeassistant/family-states")) {
        return json({ entities: HA_ENTITIES, fetchedAt: "2026-12-07T10:00:05.000Z" });
      }
      if (url === "/api/catalogue" && method === "POST") {
        if (refuse.has(String(body!.entity_id))) return json({ error: "already catalogued" }, 409);
        const added = row(`c${next++}`, String(body!.entity_id), String(body!.name), (body!.room_id as string) ?? null);
        catalogue.push(added);
        return json({ item: added }, 201);
      }
      const patch = url.match(/^\/api\/catalogue\/(c\d+)$/);
      if (patch && method === "PATCH") {
        const target = catalogue.find((r) => r.id === patch[1])!;
        if (body!.favourite !== undefined) {
          target.favourite = Boolean(body!.favourite);
          target.favourite_position = target.favourite ? 0 : null;
        }
        if (body!.all_off !== undefined) target.all_off = Boolean(body!.all_off);
        return json({ item: target });
      }
      if (url.startsWith("/api/catalogue")) return json({ items: catalogue });
      return json({ error: "not stubbed" }, 404);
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
    (toast as { error: unknown }).error = realError;
    useFamilyStore.setState({ family: null });
  });

  const click = (el: Element) => act(async () => void (el as HTMLElement).click());
  const key = (el: Element, k: string) =>
    act(async () => {
      el.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: k, bubbles: true }));
    });
  /** Lets time pass until `ready` holds, for at most two seconds. */
  const until = async (ready: () => boolean) => {
    for (let waited = 0; !ready() && waited < 2_000; waited += 25) await dom.wait(25);
  };
  const byLabel = (label: string) => dom.document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  const buttonWithText = (text: string, scope: ParentNode = dom.document) =>
    Array.from(scope.querySelectorAll("button")).find((b) => b.textContent?.trim() === text) ?? null;
  const dialog = () => dom.document.querySelector<HTMLElement>('[role="dialog"]');
  const tick = (name: string) =>
    Array.from(dialog()!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).find(
      (box) => box.closest("label")?.textContent?.includes(name),
    ) ?? null;
  const allOffSwitch = () =>
    dialog()?.querySelector<HTMLElement>(`button[role="switch"][aria-label="${en.catalogue.allOffLabel}"]`) ?? null;

  async function openAdd() {
    await click(buttonWithText(en.catalogue.addDevice)!);
    await until(() => tick("Kettle") !== null);
    expect(tick("Kettle"), "the add dialog lists entities with a tick each").not.toBeNull();
  }

  async function chooseAddRoom(name: string) {
    const trigger = dialog()!.querySelector<HTMLElement>("#catalogue-add-room")!;
    expect(trigger.textContent, "the room starts as no room").toContain(en.catalogue.roomNone);
    await key(trigger, "Enter");
    await until(() => dom.document.querySelector('[role="option"]') !== null);
    const option = Array.from(dom.document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (o) => o.textContent?.trim() === name,
    )!;
    await key(option, "Enter");
    await until(() => trigger.textContent?.includes(name) ?? false);
    expect(trigger.textContent).toContain(name);
  }

  test("the star puts a device on the favourites, and says so", async () => {
    await mount();
    const star = byLabel("Favourite: Hall light");
    expect(star, "each row has a star named after its device").not.toBeNull();
    expect(star!.tagName).toBe("BUTTON");
    expect(star!.getAttribute("aria-pressed")).toBe("false");
    await click(star!);
    await until(() => byLabel("Favourite: Hall light")?.getAttribute("aria-pressed") === "true");
    expect(requests).toEqual([
      { method: "PATCH", url: "/api/catalogue/c1", body: { family_id: FAMILY, favourite: true } },
    ]);
    expect(byLabel("Favourite: Hall light")!.getAttribute("aria-pressed")).toBe("true");

    await click(byLabel("Favourite: Hall light")!);
    await until(() => byLabel("Favourite: Hall light")?.getAttribute("aria-pressed") === "false");
    expect(requests[1].body).toEqual({ family_id: FAMILY, favourite: false });
    expect(failures).toEqual([]);
  });

  test("the All off switch is in the edit dialog for switches only", async () => {
    await mount();
    await click(byLabel("Edit Hall light")!);
    await until(() => dialog() !== null);
    expect(dialog(), "the light's edit dialog is open").not.toBeNull();
    expect(allOffSwitch(), "a light is always in All off; nothing to tick").toBeNull();
    await click(buttonWithText(en.common.cancel, dialog()!)!);
    await until(() => dialog() === null);

    await click(byLabel("Edit Freezer plug")!);
    await until(() => allOffSwitch() !== null);
    const toggle = allOffSwitch()!;
    expect(toggle.getAttribute("aria-checked"), "switches are opt-in").toBe("false");
    expect(dialog()!.textContent).toContain(en.catalogue.allOffHint);
    await click(toggle);
    expect(allOffSwitch()!.getAttribute("aria-checked")).toBe("true");
    await click(buttonWithText(en.common.save, dialog()!)!);
    await until(() => requests.length > 0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: "PATCH", url: "/api/catalogue/c2" });
    expect(requests[0].body).toMatchObject({ all_off: true });
  });

  test("a light's save never sends all_off", async () => {
    await mount();
    await click(byLabel("Edit Hall light")!);
    await until(() => dialog() !== null);
    await click(buttonWithText(en.common.save, dialog()!)!);
    await until(() => requests.length > 0);
    expect(requests).toHaveLength(1);
    expect(requests[0].body).not.toHaveProperty("all_off");
  });

  test("two ticked entities and Kitchen: two POSTs into Kitchen, then the dialog closes", async () => {
    await mount();
    await openAdd();
    const add = () => buttonWithText("Add 2 devices", dialog()!);
    expect(add(), "no count before anything is ticked").toBeNull();
    await click(tick("Kettle")!);
    await click(tick("Porch")!);
    expect(tick("Kettle")!.checked).toBe(true);
    expect(tick("Porch")!.checked).toBe(true);
    await chooseAddRoom("Kitchen");
    expect(add(), "the button counts what is ticked").not.toBeNull();
    await click(add()!);
    await until(() => dialog() === null);
    expect(requests.map((r) => [r.method, r.url, r.body?.entity_id, r.body?.room_id])).toEqual([
      ["POST", "/api/catalogue", "switch.kettle", "r-kitchen"],
      ["POST", "/api/catalogue", "light.porch", "r-kitchen"],
    ]);
    expect(requests[0].body).toMatchObject({ kind: "ha_entity", name: "Kettle" });
    expect(dialog(), "everything was added, so the dialog closes").toBeNull();
    expect(failures).toEqual([]);
  });

  test("one refused: the other is added, the toast counts the failure, the refused one stays ticked", async () => {
    refuse.add("light.porch");
    await mount();
    await openAdd();
    await click(tick("Kettle")!);
    await click(tick("Porch")!);
    await chooseAddRoom("Kitchen");
    await click(buttonWithText("Add 2 devices", dialog()!)!);
    await until(() => failures.length > 0);
    await dom.wait(100);
    expect(requests.map((r) => r.body?.entity_id)).toEqual(["switch.kettle", "light.porch"]);
    expect(failures).toEqual(["1 could not be added"]);
    expect(dialog(), "the dialog stays open for the one that failed").not.toBeNull();
    expect(tick("Porch")?.checked, "the refused one stays ticked").toBe(true);
    expect(tick("Kettle"), "the added one is on the list now, not in the picker").toBeNull();
    expect(buttonWithText("Add 1 device", dialog()!)).not.toBeNull();
  });
});
