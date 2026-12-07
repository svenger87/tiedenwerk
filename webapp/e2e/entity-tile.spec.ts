import { test, expect } from "@playwright/test";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import en from "../messages/en.json";
import { COVER_FEATURE } from "../src/lib/ha-features";
import { domRender, type DomRender } from "./helpers/dom-render";
import type { HAEntity, HAServiceCall } from "../src/types/home-assistant";

/*
  EntityTile: one tile for every device on the room screen. Rendered for real
  in jsdom; `run` is the page's useEntityAction runner, stubbed here so each
  control's service call can be read off directly.

  What it must get right: the tone and the value line follow the domain table
  (a lit lamp is "active" and says how bright; an unreachable one is
  "unknown" and says nothing that looks like a value), a cover offers only the
  buttons its feature bits allow, a lock offers the one action its state calls
  for, a scene keeps the household's tap-twice setting, and the tile body and
  its control never answer each other's taps.
*/

const entity = (
  id: string,
  state: string,
  attributes: Record<string, unknown> = {},
): HAEntity => ({
  entity_id: id,
  domain: id.split(".")[0],
  name: id,
  state,
  attributes: { friendly_name: id, ...attributes },
  last_changed: "2026-12-07T10:00:00Z",
});

type Tiles = typeof import("../src/components/home-assistant/entity-tile");

test.describe("EntityTile", () => {
  let dom: DomRender;
  let client: QueryClient;
  let tiles: Tiles;
  let calls: HAServiceCall[];
  let opened: number;
  const intlProps: Omit<ComponentProps<typeof NextIntlClientProvider>, "children"> = {
    locale: "en",
    messages: en,
    timeZone: "UTC",
  };

  const run = async (
    _entityId: string,
    _expected: string | null,
    call: HAServiceCall,
  ): Promise<boolean> => {
    calls.push(call);
    return true;
  };

  test.beforeEach(async () => {
    calls = [];
    opened = 0;
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    dom = await domRender();
    for (const key of Object.keys(require.cache)) {
      if (/[\\/]@radix-ui[\\/]|[\\/]src[\\/](components|hooks)[\\/]/.test(key)) delete require.cache[key];
    }
    tiles = require("../src/components/home-assistant/entity-tile") as Tiles;
  });

  test.afterEach(async () => {
    await dom.render(null);
    dom.close();
    client.clear();
  });

  const wrap = (node: ReactNode) =>
    dom.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          NextIntlClientProvider,
          intlProps as ComponentProps<typeof NextIntlClientProvider>,
          node,
        ),
      ),
    );

  const mount = (
    e: HAEntity | undefined,
    id: string,
    extra: Partial<ComponentProps<Tiles["EntityTile"]>> = {},
  ) =>
    wrap(
      createElement(tiles.EntityTile, {
        entityId: id,
        entity: e,
        // What useEntityAction.displayState answers: no reading is undefined.
        displayState: e && !["unavailable", "unknown", ""].includes(e.state) ? e.state : undefined,
        name: `Name of ${id}`,
        size: "regular",
        loading: false,
        onOpen: () => {
          opened += 1;
        },
        run,
        ...extra,
      }),
    );

  const tile = () => dom.document.querySelector<HTMLElement>("[data-tile]")!;
  /** Every control on the tile: everything pressable except the tile's own open button. */
  const controls = () =>
    Array.from(tile().querySelectorAll<HTMLElement>("button, [role='switch']")).filter(
      (el) => !el.hasAttribute("data-tile-open"),
    );
  const button = (text: string) =>
    controls().find((el) => el.textContent?.trim() === text) as HTMLButtonElement | undefined;
  const click = (el: HTMLElement) => act(async () => el.click());

  test("a lit lamp: switch on, active tone, its brightness on the value line", async () => {
    await mount(entity("light.desk", "on", { brightness: 153 }), "light.desk");
    const sw = tile().querySelector<HTMLElement>("[role='switch']")!;
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(sw.hasAttribute("disabled")).toBe(false);
    expect(tile().getAttribute("data-tone")).toBe("active");
    expect(tile().textContent).toContain("60%");
  });

  test("an unreachable lamp: switch disabled, unknown tone, nothing that looks like a value", async () => {
    await mount(entity("light.desk", "unavailable", { brightness: 153 }), "light.desk");
    const sw = tile().querySelector<HTMLElement>("[role='switch']")!;
    expect(sw.hasAttribute("disabled")).toBe(true);
    expect(tile().getAttribute("data-tone")).toBe("unknown");
    expect(tile().textContent).toContain(en.homeAutomation.unavailable);
    expect(tile().textContent).not.toMatch(/\d+%/);
  });

  test("a lamp the poll has not answered for yet shows a placeholder, not \"Not reachable\"", async () => {
    await mount(undefined, "light.desk", { loading: true });
    expect(tile().getAttribute("aria-busy")).toBe("true");
    expect(tile().textContent).not.toContain(en.homeAutomation.unavailable);
  });

  test("a cover that can only be positioned offers no buttons, and says where it is", async () => {
    await mount(
      entity("cover.blind", "open", {
        supported_features: COVER_FEATURE.SET_POSITION,
        current_position: 40,
      }),
      "cover.blind",
    );
    expect(controls()).toHaveLength(0);
    expect(tile().textContent).toContain("40%");
  });

  test("a cover with open, close and stop offers all three, and Stop stops it", async () => {
    await mount(
      entity("cover.blind", "opening", {
        supported_features: COVER_FEATURE.OPEN | COVER_FEATURE.CLOSE | COVER_FEATURE.STOP,
        current_position: 40,
      }),
      "cover.blind",
    );
    expect(controls().map((el) => el.textContent?.trim())).toEqual([
      en.homeAutomation.open,
      en.homeAutomation.entityDetail.stopButton,
      en.homeAutomation.close,
    ]);
    await click(button(en.homeAutomation.entityDetail.stopButton)!);
    expect(calls).toEqual([{ domain: "cover", service: "stop_cover", entity_id: "cover.blind" }]);
    expect(opened).toBe(0);
  });

  test("a cover that cannot stop offers no Stop", async () => {
    await mount(
      entity("cover.garage", "closed", { supported_features: COVER_FEATURE.OPEN | COVER_FEATURE.CLOSE }),
      "cover.garage",
    );
    expect(controls().map((el) => el.textContent?.trim())).toEqual([
      en.homeAutomation.open,
      en.homeAutomation.close,
    ]);
  });

  test("a locked lock offers Unlock, and Unlock goes through the runner as lock.unlock", async () => {
    await mount(entity("lock.front", "locked"), "lock.front");
    expect(button(en.homeAutomation.lock)).toBeUndefined();
    await click(button(en.homeAutomation.unlock)!);
    expect(calls).toEqual([{ domain: "lock", service: "unlock", entity_id: "lock.front" }]);
  });

  test("an unlocked lock offers Lock", async () => {
    await mount(entity("lock.front", "unlocked"), "lock.front");
    expect(button(en.homeAutomation.unlock)).toBeUndefined();
    await click(button(en.homeAutomation.lock)!);
    expect(calls).toEqual([{ domain: "lock", service: "lock", entity_id: "lock.front" }]);
  });

  test("a scene arms on the first tap and runs on the second", async () => {
    await mount(entity("scene.evening", "2026-12-07T09:00:00Z"), "scene.evening");
    const activate = en.homeAutomation.entityDetail.activateButton;
    await click(button(activate)!);
    expect(calls).toHaveLength(0);
    expect(button(en.homeAutomation.tapAgain)).toBeDefined();
    await click(button(en.homeAutomation.tapAgain)!);
    expect(calls).toEqual([{ domain: "scene", service: "turn_on", entity_id: "scene.evening" }]);
  });

  test("with tap-twice switched off, one tap runs the scene", async () => {
    await mount(entity("scene.evening", "2026-12-07T09:00:00Z"), "scene.evening", { runTapTwice: false });
    await click(button(en.homeAutomation.entityDetail.activateButton)!);
    expect(calls).toEqual([{ domain: "scene", service: "turn_on", entity_id: "scene.evening" }]);
  });

  test("tapping the tile opens it; tapping its control does not", async () => {
    await mount(entity("light.desk", "off"), "light.desk");
    const open = tile().querySelector<HTMLElement>("[data-tile-open]")!;
    expect(open.tagName).toBe("BUTTON");
    expect(open.getAttribute("aria-label")).toBe("Name of light.desk");
    await click(open);
    expect(opened).toBe(1);
    expect(calls).toHaveLength(0);
    await click(tile().querySelector<HTMLElement>("[role='switch']")!);
    expect(opened).toBe(1);
    expect(calls).toEqual([{ domain: "light", service: "turn_on", entity_id: "light.desk" }]);
  });

  test("every control has a name and a 44 px target", async () => {
    const all = [
      entity("light.desk", "on"),
      entity("lock.front", "locked"),
      entity("lock.back", "jammed"),
      entity("cover.blind", "open", { supported_features: 15 }),
      entity("scene.evening", "2026-12-07T09:00:00Z"),
    ];
    for (const e of all) {
      await mount(e, e.entity_id);
      const list = controls();
      expect(list.length, e.entity_id).toBeGreaterThan(0);
      for (const el of list) {
        const name = el.getAttribute("aria-label") || el.textContent?.trim();
        expect(name, `${e.entity_id} control`).toBeTruthy();
        const target = el.closest<HTMLElement>("[class*='min-h-11']");
        expect(target && tile().contains(target) && target !== tile(), `${e.entity_id} ${name}`).toBe(true);
      }
    }
  });

  test("a compact tile carries the same controls", async () => {
    await mount(entity("lock.front", "locked"), "lock.front", { size: "compact" });
    expect(button(en.homeAutomation.unlock)).toBeDefined();
    expect(tile().getAttribute("data-size")).toBe("compact");
  });

  test("a photo replaces the icon circle", async () => {
    await mount(entity("light.desk", "on"), "light.desk", { imageUrl: "/files/desk.jpg" });
    expect(tile().querySelector("img")?.getAttribute("src")).toBe("/files/desk.jpg");
    expect(tile().querySelector("[data-tile-icon]")).toBeNull();
  });

  test("a ValueTile shows its label and value in its tone", async () => {
    const { Zap } = require("lucide-react") as typeof import("lucide-react");
    await wrap(
      createElement(tiles.ValueTile, {
        icon: Zap,
        label: "Solar now",
        value: "2.4 kW",
        tone: "active",
        size: "regular",
      }),
    );
    expect(tile().getAttribute("data-tone")).toBe("active");
    expect(tile().textContent).toContain("Solar now");
    expect(tile().textContent).toContain("2.4 kW");
    expect(tile().querySelector("button")).toBeNull();
  });
});
