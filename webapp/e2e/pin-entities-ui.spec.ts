import { test, expect } from "@playwright/test";
import { act, createElement, type ComponentProps } from "react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import de from "../messages/de.json";
import { useFamilyStore } from "../src/stores/family-store";
import { domRender, type DomRender } from "./helpers/dom-render";
import { settingRows } from "./helpers/setting-rows";
import type { Family } from "../src/types/database";

/**
 * "Also ask for the PIN for…" in Settings → Home Assistant → Opening needs the
 * PIN: what is on the list, what Home Assistant no longer knows, and the
 * scripts it points out. What the list does is in ha-pin-to-open.spec.ts.
 */

const FAMILY = "fam-pin-entities";
const words = de.settings.homeassistant;

test.describe("the list under the switch", () => {
  let dom: DomRender;
  let client: QueryClient;
  let stored: Record<string, unknown>;
  let saved: Array<{ key: string; value: unknown }>;
  let entities: Array<{ entity_id: string; name: string }> | null;
  let hints: string[] | null;
  const realFetch = globalThis.fetch;

  test.beforeEach(async () => {
    stored = { ha_pin_to_open: true, ha_pin_entities: ["switch.gate", "script.old_name"] };
    saved = [];
    entities = [
      { entity_id: "switch.gate", name: "Hoftor" },
      { entity_id: "script.open_gate", name: "Tor öffnen" },
      { entity_id: "light.hall", name: "Flur" },
    ];
    hints = ["script.open_gate", "switch.gate"];
    useFamilyStore.setState({ family: { id: FAMILY, name: "Test" } as Family });
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/session/token")) return Response.json({ token: "t", expiresAt: Math.floor(Date.now() / 1000) + 3600, session: "ok" });
      if (url.startsWith("/api/pin?")) return Response.json({ set: true });
      if (url.startsWith("/api/homeassistant/pin-suggestions")) return hints ? Response.json({ scripts: hints }) : Response.json({ error: "x" }, { status: 502 });
      if (url.startsWith("/api/homeassistant/states")) {
        return entities ? Response.json({ entities: entities.map((e) => ({ ...e, domain: e.entity_id.split(".")[0], state: "off", attributes: {} })) }) : Response.json({ error: "x" }, { status: 502 });
      }
      if (url === "/api/settings" && init?.method === "PUT") {
        const { key, value } = JSON.parse(String(init.body)) as { key: string; value: unknown };
        saved.push({ key, value });
        stored[key] = value;
        return Response.json({ value });
      }
      if (url.includes("/settings")) return Response.json(settingRows(url, (key) => stored[key]));
      return Response.json([], { status: 200 });
    }) as typeof fetch;
    client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    dom = await domRender();
    // Radix decides at load time whether layout effects run: load it with a document there.
    for (const key of Object.keys(require.cache)) {
      if (/[\\/]@radix-ui[\\/]|[\\/]src[\\/](components|hooks)[\\/]/.test(key)) delete require.cache[key];
    }
  });
  test.afterEach(async () => {
    await dom.render(null);
    await dom.wait(10);
    dom.close();
    client.clear();
    globalThis.fetch = realFetch;
    useFamilyStore.setState({ family: null });
  });

  const show = async () => {
    const { PinToOpenCard } = require("../src/components/settings/pin-to-open-card") as typeof import("../src/components/settings/pin-to-open-card");
    await dom.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(NextIntlClientProvider, { locale: "de", messages: de, timeZone: "UTC" } as unknown as ComponentProps<typeof NextIntlClientProvider>, createElement(PinToOpenCard)),
      ),
    );
    await until(() => !!dom.document.querySelector("#pin-to-open-switch"));
    await dom.wait(150);
  };
  const until = async (ready: () => boolean) => {
    for (let waited = 0; !ready() && waited < 4_000; waited += 25) await dom.wait(25);
    expect(ready()).toBe(true);
  };
  const text = () => dom.document.body.textContent!;
  const button = (label: string) =>
    Array.from(dom.document.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === label || b.textContent === label);
  const press = async (label: string) => {
    await until(() => !!button(label) && !button(label)!.disabled);
    await act(async () => button(label)!.click());
  };

  test("an entity Home Assistant no longer knows stays listed and says so; both can be taken off", async () => {
    await show();
    await until(() => text().includes("Hoftor"));
    const row = (id: string) => dom.document.querySelector(`li[data-entity-id="${id}"]`)!.textContent!;
    expect(row("switch.gate")).not.toContain(words.pinEntitiesGone);
    expect(row("script.old_name")).toContain(words.pinEntitiesGone);
    await press(words.pinEntitiesRemove.replace("{name}", "script.old_name"));
    await until(() => saved.length === 1);
    expect(saved).toEqual([{ key: "ha_pin_entities", value: ["switch.gate"] }]);
    await until(() => !text().includes("script.old_name"));
  });

  test("with Home Assistant away nothing is called gone, and the list can still be changed", async () => {
    entities = null;
    hints = null;
    await show();
    await until(() => text().includes("switch.gate"));
    expect(text()).not.toContain(words.pinEntitiesGone);
    expect(dom.document.querySelector('[data-testid="pin-suggestions"]')).toBeNull();
    await press(words.pinEntitiesRemove.replace("{name}", "switch.gate"));
    await until(() => saved.length === 1);
    expect(saved[0].value).toEqual(["script.old_name"]);
  });

  test("a script that says nothing of what it does is pointed out, added with one tap, and then not again", async () => {
    await show();
    const hint = words.pinSuggestionsAdd.replace("{name}", "Tor öffnen");
    await until(() => !!button(hint));
    // On the list already.
    expect(button(words.pinSuggestionsAdd.replace("{name}", "Hoftor"))).toBeUndefined();
    await press(hint);
    await until(() => saved.length === 1);
    expect(saved).toEqual([{ key: "ha_pin_entities", value: ["switch.gate", "script.old_name", "script.open_gate"] }]);
    await until(() => !button(hint));
  });

  test("a damaged list says why everything asks, shows what is left of it and can be saved again", async () => {
    const many = Array.from({ length: 103 }, (_, i) => `switch.s${i}`);
    for (const [damaged, left] of [["switch.gate", []], [["switch.gate", "lock.front", 7], ["switch.gate"]], [many, many.slice(0, 100)]] as [unknown, string[]][]) {
      saved = [];
      stored.ha_pin_entities = damaged;
      client.clear();
      await show();
      await until(() => text().includes(words.pinEntitiesDamaged));
      const rows = Array.from(dom.document.querySelectorAll('[data-testid="pin-entities"] li[data-entity-id]'));
      expect(rows.map((li) => li.getAttribute("data-entity-id"))).toEqual(left);
      await press(words.pinEntitiesSaveAgain);
      await until(() => saved.length === 1);
      expect(saved).toEqual([{ key: "ha_pin_entities", value: left }]);
      await until(() => !text().includes(words.pinEntitiesDamaged));
      await dom.render(null);
    }
    // One that is fine, or was never made, says nothing of the kind.
    for (const fine of [["switch.gate"], undefined]) {
      stored.ha_pin_entities = fine;
      client.clear();
      await show();
      expect(text()).toContain(words.pinEntitiesHeading);
      expect(text()).not.toContain(words.pinEntitiesDamaged);
      await dom.render(null);
    }
  });

  test("switched off, the list is not there", async () => {
    stored.ha_pin_to_open = false;
    await show();
    expect(dom.document.querySelector('[data-testid="pin-entities"]')).toBeNull();
  });
});
