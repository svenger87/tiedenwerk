import { test, expect } from "@playwright/test";
import { createElement, type ComponentProps } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import en from "../messages/en.json";
import { domRender, type DomRender } from "./helpers/dom-render";
import { useScreensaverData } from "../src/hooks/use-screensaver-data";
import { ScreensaverDataProvider } from "../src/components/layouts/screensaver-data-context";
import { VehiclesWidget } from "../src/components/layouts/saver-widgets/vehicles";
import { EnergyWidget } from "../src/components/layouts/saver-widgets/energy";
import { useFamilyStore } from "../src/stores/family-store";

/*
  The screensaver's car and energy boxes, rendered from the screensaver's own
  data hook against stubbed endpoints.

  The car box read `settings.tesla_config`, the single-Tesla blob that
  migration 046 copied into the vehicles table and left behind: a car edited
  or added under Settings -> Vehicles never reached the screensaver, a car
  that is not a Tesla never could, and it was always labelled "Tesla" with its
  range in "km". The energy box parseFloat'ed the states, so a sensor Home
  Assistant reported as "unavailable" read "NaN W" and "NaN%".
*/

const SRC = join(__dirname, "..", "src");
const FAMILY = "11111111-1111-1111-1111-111111111111";
// Checked without children, which come as the third argument.
const intlProps: Omit<ComponentProps<typeof NextIntlClientProvider>, "children"> = { locale: "en", messages: en, timeZone: "UTC" };
const intl = intlProps as ComponentProps<typeof NextIntlClientProvider>;

type Entity = { entity_id: string; state: string; attributes: Record<string, unknown> };
const ent = (entity_id: string, state: string, unit?: string): Entity => ({
  entity_id,
  state,
  attributes: unit ? { unit_of_measurement: unit } : {},
});

interface Stub {
  settings: Record<string, unknown>;
  vehicles: unknown[];
  entities: Entity[];
}

function Harness() {
  const data = useScreensaverData();
  const box = { width: 400, height: 300 };
  const item = {} as never;
  // Checked without children, which come as the third argument.
  const provider = { value: data } as ComponentProps<typeof ScreensaverDataProvider>;
  return createElement(
    ScreensaverDataProvider,
    provider,
    createElement("div", { id: "cars" }, createElement(VehiclesWidget, { box, item })),
    createElement("div", { id: "energy" }, createElement(EnergyWidget, { box, item })),
  );
}

test.describe("screensaver car and energy boxes", () => {
  let dom: DomRender;
  let stub: Stub;
  let stateRequests: string[];
  const realFetch = globalThis.fetch;

  test.beforeEach(async () => {
    stateRequests = [];
    dom = await domRender();
    globalThis.fetch = (async (input: string) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/settings" && url.searchParams.get("key") === "home_assistant") {
        return Response.json({ value: stub.settings });
      }
      if (url.pathname === "/api/vehicles") return Response.json({ vehicles: stub.vehicles });
      // Since #853 the screensaver reads the family's shared poll: the server
      // answers with every entity the family uses, and the box picks its own.
      if (url.pathname === "/api/homeassistant/family-states") {
        stateRequests.push(url.pathname);
        return Response.json({ entities: stub.entities });
      }
      return new Response("null", { status: 404 });
    }) as typeof fetch;
    useFamilyStore.setState({ family: { id: FAMILY } as never });
  });

  test.afterEach(() => {
    dom.close();
    globalThis.fetch = realFetch;
    useFamilyStore.setState({ family: null });
  });

  async function show() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await dom.render(
      createElement(QueryClientProvider, { client }, createElement(NextIntlClientProvider, intl, createElement(Harness))),
    );
    await dom.wait(300);
    return {
      cars: dom.document.getElementById("cars")!.textContent ?? "",
      energy: dom.document.getElementById("energy")!.textContent ?? "",
    };
  }

  const HA = { url: "http://ha.local", access_token: "token" };

  test("shows the cars from the vehicles table, by name and in their own units", async () => {
    stub = {
      // The leftover blob names a car that is no longer configured anywhere.
      settings: {
        ...HA,
        tesla_config: { battery_level: "sensor.old_tesla_battery", show_on_screensaver: true },
      },
      vehicles: [
        {
          id: "v1",
          vendor: "tesla",
          nickname: "Model Y",
          config: { battery_level: "sensor.my_battery", battery_range: "sensor.my_range", show_on_screensaver: true },
        },
        {
          // A non-Tesla car with the legacy `range` key and a range in miles.
          id: "v2",
          vendor: "generic-ev",
          nickname: "Zoe",
          config: { battery_level: "sensor.zoe_battery", range: "sensor.zoe_range", show_on_screensaver: true },
        },
        {
          // Not switched on for the screensaver: not shown, not even fetched.
          id: "v3",
          vendor: "generic-ev",
          nickname: "Van",
          config: { battery_level: "sensor.van_battery" },
        },
      ],
      entities: [
        ent("sensor.old_tesla_battery", "12", "%"),
        ent("sensor.my_battery", "81", "%"),
        ent("sensor.my_range", "402", "km"),
        ent("sensor.zoe_battery", "57", "%"),
        ent("sensor.zoe_range", "143", "mi"),
        ent("sensor.van_battery", "33", "%"),
      ],
    };
    const { cars } = await show();
    expect(cars).toContain("Model Y");
    expect(cars).toContain("81%");
    expect(cars).toContain("402 km");
    expect(cars).toContain("Zoe");
    expect(cars).toContain("57%");
    expect(cars).toContain("143 mi");
    expect(cars, "no hardcoded name").not.toContain("Tesla");
    expect(cars, "the leftover tesla_config is not read").not.toContain("12%");
    expect(cars).not.toContain("Van");
    expect(stateRequests.length, "the boxes read the shared poll").toBeGreaterThan(0);
  });

  test("a car switched off for the screensaver is not shown, whatever tesla_config says", async () => {
    stub = {
      settings: { ...HA, tesla_config: { battery_level: "sensor.my_battery", show_on_screensaver: true } },
      vehicles: [
        { id: "v1", vendor: "tesla", nickname: "Model Y", config: { battery_level: "sensor.my_battery", show_on_screensaver: false } },
      ],
      entities: [ent("sensor.my_battery", "81", "%")],
    };
    const { cars } = await show();
    expect(cars).toBe("");
  });

  test("an unavailable car battery is a dash, not NaN", async () => {
    stub = {
      settings: HA,
      vehicles: [
        { id: "v1", vendor: "tesla", nickname: "Model Y", config: { battery_level: "sensor.my_battery", show_on_screensaver: true } },
      ],
      entities: [ent("sensor.my_battery", "unavailable")],
    };
    const { cars } = await show();
    expect(cars).toContain("Model Y");
    expect(cars).toContain("—");
    expect(cars).not.toContain("NaN");
  });

  test("an unavailable energy sensor is a dash, not NaN", async () => {
    stub = {
      settings: {
        ...HA,
        energy_config: {
          show_on_screensaver: true,
          solar_power: "sensor.solar",
          battery_soc: "sensor.soc",
          grid_power: "sensor.grid",
        },
      },
      vehicles: [],
      entities: [ent("sensor.solar", "1500", "W"), ent("sensor.soc", "unavailable"), ent("sensor.grid", "unknown")],
    };
    const { energy } = await show();
    expect(energy).toContain("1.5 kW");
    expect(energy).not.toContain("NaN");
    // Battery and grid keep their rows, with a dash and a neutral grid label.
    expect(energy).toMatch(/Battery—/);
    expect(energy).toMatch(/Grid—/);
  });

  test("an unavailable solar sensor still shows the box, with a dash", async () => {
    stub = {
      settings: { ...HA, energy_config: { show_on_screensaver: true, solar_power: "sensor.solar", grid_power: "sensor.grid" } },
      vehicles: [],
      entities: [ent("sensor.solar", "unavailable"), ent("sensor.grid", "-420", "W")],
    };
    const { energy } = await show();
    expect(energy).toMatch(/Solar—/);
    expect(energy).toContain("Grid export");
    expect(energy).toContain("420 W");
    expect(energy).not.toContain("NaN");
  });

  test("a grid sensor in kW reads 1.2 kW on the row, not 1.2 W", async () => {
    stub = {
      settings: { ...HA, energy_config: { show_on_screensaver: true, solar_power: "sensor.solar", grid_power: "sensor.grid" } },
      vehicles: [],
      entities: [ent("sensor.solar", "0.8", "kW"), ent("sensor.grid", "1.2", "kW")],
    };
    const { energy } = await show();
    expect(energy).toContain("Grid import1.2 kW");
    expect(energy).toContain("Solar800 W");
    expect(energy).not.toMatch(/1\.2 W|1 W/);
  });

  test("the rows read the energy model: a grid set up as import and export sensors has its row", async () => {
    stub = {
      settings: {
        ...HA,
        energy_config: {
          show_on_screensaver: true,
          solar_power: "sensor.solar",
          grid_import_power: "sensor.imp",
          grid_export_power: "sensor.exp",
        },
      },
      vehicles: [],
      entities: [ent("sensor.solar", "3000", "W"), ent("sensor.imp", "0", "W"), ent("sensor.exp", "1.5", "kW")],
    };
    const { energy } = await show();
    expect(energy).toContain("Grid export1.5 kW");
  });

  test("an inverted grid sensor flips import and export on the row", async () => {
    stub = {
      settings: {
        ...HA,
        energy_config: { show_on_screensaver: true, solar_power: "sensor.solar", grid_power: "sensor.grid", invert: { grid_power: true } },
      },
      vehicles: [],
      entities: [ent("sensor.solar", "3000", "W"), ent("sensor.grid", "700", "W")],
    };
    const { energy } = await show();
    expect(energy).toContain("Grid export700 W");
  });
});

test("nothing reads settings.tesla_config any more", () => {
  const hook = readFileSync(join(SRC, "hooks", "use-screensaver-data.ts"), "utf8");
  const ha = readFileSync(join(SRC, "hooks", "use-home-assistant.ts"), "utf8");
  expect(hook).not.toMatch(/tesla_?config/i);
  expect(ha).not.toMatch(/useTeslaConfig|tesla_config/);
});
