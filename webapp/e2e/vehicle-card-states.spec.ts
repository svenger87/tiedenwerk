import { test, expect } from "@playwright/test";
import { createElement, type ComponentProps, type ComponentType } from "react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import en from "../messages/en.json";
import { domRender, type DomRender } from "./helpers/dom-render";
import { teslaDriver } from "../src/plugins/vehicles/drivers/tesla";
import { genericEvDriver } from "../src/plugins/vehicles/drivers/generic-ev";
import { useFamilyStore } from "../src/stores/family-store";
import type { Vehicle } from "../src/types/database";

/*
  The vehicle cards when Home Assistant has nothing to say yet, or nothing
  at all.

  - A battery sensor that is unknown read as a red "0%" over an empty bar: a
    flat battery stated as fact. A lock with no reading read as a red
    "Unlocked". Both are a dash now, in a neutral colour.
  - While the states were on their way, the card drew all of that and then
    changed its mind; it shows its outline instead.
  - The lock tile was labelled "Doors", next to a second, real "Doors" row.
  - The refresh button refetched the Home Assistant settings, so the car's
    values did not move; it asks for the car's states (and charts) again.
  - Settings called a car "needs config" when it lacked a vehicle-state
    entity the card never needed.
*/

const FAMILY = "11111111-1111-1111-1111-111111111111";
// Checked without children, which come as the third argument.
const intlProps: Omit<ComponentProps<typeof NextIntlClientProvider>, "children"> = { locale: "en", messages: en, timeZone: "UTC" };
const intl = intlProps as ComponentProps<typeof NextIntlClientProvider>;

type Entity = { entity_id: string; state: string; attributes: Record<string, unknown> };
const ent = (entity_id: string, state: string, attributes: Record<string, unknown> = {}): Entity => ({
  entity_id,
  state,
  attributes,
});

const TESLA_CONFIG = {
  battery_level: "sensor.my_battery",
  battery_range: "sensor.my_range",
  locked: "lock.my_doors",
  doors: "binary_sensor.my_doors",
  charging_rate: "sensor.my_power",
};

const vehicle = (vendor: "tesla" | "generic-ev", config: Record<string, unknown>): Vehicle =>
  ({ id: "v1", family_id: FAMILY, vendor, nickname: "Model Y", color: null, config, image_url: null, position: 0 }) as unknown as Vehicle;

test.describe("vehicle cards", () => {
  let dom: DomRender;
  let entities: Entity[];
  let hold: Promise<void> | null;
  let requests: string[];
  const realFetch = globalThis.fetch;

  test.beforeEach(async () => {
    entities = [];
    hold = null;
    requests = [];
    dom = await domRender();
    globalThis.fetch = (async (input: string) => {
      const url = new URL(String(input), "http://localhost");
      requests.push(url.pathname);
      if (url.pathname === "/api/settings") {
        return Response.json({ value: { url: "http://ha.local", access_token: "token" } });
      }
      // Since #853 the cards read the family's shared poll: the server answers
      // with every entity the family uses, each card picks its own.
      if (url.pathname === "/api/homeassistant/family-states") {
        if (hold) await hold;
        return Response.json({ entities });
      }
      if (url.pathname === "/api/homeassistant/history") return Response.json({ histories: [] });
      return new Response("null", { status: 404 });
    }) as typeof fetch;
    useFamilyStore.setState({ family: { id: FAMILY } as never });
  });

  test.afterEach(() => {
    dom.close();
    globalThis.fetch = realFetch;
    useFamilyStore.setState({ family: null });
  });

  async function show(Component: ComponentType<{ vehicle: Vehicle }>, v: Vehicle) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await dom.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(NextIntlClientProvider, intl, createElement(Component, { vehicle: v })),
      ),
    );
    await dom.wait(200);
  }

  const text = () => dom.document.body.textContent ?? "";
  const count = (path: string) => requests.filter((p) => p === path).length;

  test("Tesla card: an unknown battery is a neutral dash, not a red 0%", async () => {
    entities = [ent("sensor.my_battery", "unknown"), ent("sensor.my_range", "402", { unit_of_measurement: "km" })];
    await show(teslaDriver.Card, vehicle("tesla", TESLA_CONFIG));
    const charge = [...dom.document.querySelectorAll("p.text-4xl")][0];
    expect(charge?.textContent).toBe("—");
    expect(charge?.className).not.toContain("text-destructive");
    expect(text()).not.toMatch(/(^|\D)0%/);
  });

  test("Tesla card: a lock with no reading is a dash, labelled as the lock", async () => {
    entities = [ent("sensor.my_battery", "80", { unit_of_measurement: "%" }), ent("lock.my_doors", "unavailable")];
    await show(teslaDriver.Card, vehicle("tesla", TESLA_CONFIG));
    const lock = dom.document.querySelector('[data-testid="tesla-lock"]');
    expect(lock, "the lock tile").not.toBeNull();
    expect(lock!.textContent).toBe("Lock—");
    expect(lock!.innerHTML).not.toContain("destructive");
    // "Doors" is the open/closed row, once.
    expect(text().match(/Doors/g)?.length).toBe(1);
  });

  test("Tesla card: an unlocked car reads Unlocked, not Open", async () => {
    entities = [ent("sensor.my_battery", "80", { unit_of_measurement: "%" }), ent("lock.my_doors", "unlocked")];
    await show(teslaDriver.Card, vehicle("tesla", TESLA_CONFIG));
    expect(dom.document.querySelector('[data-testid="tesla-lock"]')!.textContent).toBe("LockUnlocked");
  });

  test("Tesla card: shows its outline while the states load", async () => {
    let release!: () => void;
    hold = new Promise<void>((resolve) => (release = resolve));
    await show(teslaDriver.Card, vehicle("tesla", TESLA_CONFIG));
    expect(dom.document.querySelector('[data-testid="vehicle-loading"]')).not.toBeNull();
    expect(text()).not.toContain("Unlocked");
    entities = [ent("sensor.my_battery", "80", { unit_of_measurement: "%" })];
    release();
    await dom.wait(200);
    expect(dom.document.querySelector('[data-testid="vehicle-loading"]')).toBeNull();
    expect(text()).toContain("80");
  });

  test("Tesla card: refresh asks for the car's states and history, not the settings", async () => {
    entities = [ent("sensor.my_battery", "80", { unit_of_measurement: "%" })];
    await show(teslaDriver.Card, vehicle("tesla", TESLA_CONFIG));
    const before = {
      states: count("/api/homeassistant/family-states"),
      history: count("/api/homeassistant/history"),
      settings: count("/api/settings"),
    };
    expect(before.states).toBeGreaterThan(0);
    const button = dom.document.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]');
    expect(button).not.toBeNull();
    await dom.wait(0);
    button!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    await dom.wait(200);
    expect(count("/api/homeassistant/family-states")).toBe(before.states + 1);
    expect(count("/api/homeassistant/history")).toBeGreaterThan(before.history);
    expect(count("/api/settings")).toBe(before.settings);
  });

  test("Tesla widget card: an unknown battery is a neutral dash", async () => {
    entities = [ent("sensor.my_battery", "unavailable")];
    await show(teslaDriver.WidgetCard, vehicle("tesla", TESLA_CONFIG));
    const charge = dom.document.querySelector("p.text-3xl");
    expect(charge?.textContent).toBe("—");
    expect(charge?.className).not.toContain("text-destructive");
  });

  test("generic card: an unknown battery is a neutral dash, and it shows its outline while loading", async () => {
    let release!: () => void;
    hold = new Promise<void>((resolve) => (release = resolve));
    entities = [ent("sensor.my_battery", "unknown")];
    await show(genericEvDriver.Card, vehicle("generic-ev", { battery_level: "sensor.my_battery" }));
    expect(dom.document.querySelector('[data-testid="vehicle-loading"]')).not.toBeNull();
    release();
    await dom.wait(200);
    const charge = dom.document.querySelector("p.text-4xl");
    expect(charge?.textContent).toBe("—");
    expect(charge?.className).not.toContain("text-destructive");
  });

  test("generic widget card: an unknown battery is a neutral dash", async () => {
    entities = [ent("sensor.my_battery", "unknown")];
    await show(genericEvDriver.WidgetCard, vehicle("generic-ev", { battery_level: "sensor.my_battery" }));
    const charge = dom.document.querySelector("p.text-3xl");
    expect(charge?.textContent).toBe("—");
    expect(charge?.className).not.toContain("text-destructive");
  });
});

test("Tesla: settings and the card agree on what configured means", () => {
  // The card renders with a battery entity alone; settings used to want the
  // vehicle-state entity too and badged a working car "needs config".
  expect(teslaDriver.isConfigured({ battery_level: "sensor.my_battery" })).toBe(true);
  expect(teslaDriver.isConfigured({ state: "sensor.my_state" })).toBe(false);
  expect(teslaDriver.isConfigured({})).toBe(false);
});
