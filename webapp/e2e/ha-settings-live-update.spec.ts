import { test, expect } from "@playwright/test";
import { act, createElement } from "react";
import { QueryClient, QueryClientProvider, environmentManager } from "@tanstack/react-query";
import { useFamilyStore } from "../src/stores/family-store";
import { SETTINGS_KEYS } from "../src/lib/settings-keys";
import { domRender, type DomRender } from "./helpers/dom-render";
import type { Family } from "../src/types/database";

/*
  Home Assistant connected on a phone, and the wall screen kept the old setup:
  the change announced on the live connection refreshed ["settings", ...] but
  not the keys the Home Assistant and camera settings are read under, and a
  wall screen gets no focus or navigation that would ask again.
*/

const FAMILY = "fam-ha-settings";

class FakeEventSource {
  static last: FakeEventSource;
  static CLOSED = 2;
  readyState = 1;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, (event: unknown) => void>();
  constructor() {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.set(type, listener);
  }
  close() {}
  change(key: string) {
    return act(async () =>
      this.listeners.get("change")?.({
        data: JSON.stringify({ table: "settings", eventType: "UPDATE", new: { family_id: FAMILY, key }, old: {} }),
      }),
    );
  }
}

test.describe("Home Assistant and camera settings changed on another screen", () => {
  let dom: DomRender;
  let client: QueryClient;
  let reads: Record<string, number>;
  let status: number;
  const realFetch = globalThis.fetch;
  const realSetInterval = globalThis.setInterval;
  const g = globalThis as { EventSource?: unknown };
  const realSource = g.EventSource;

  test.beforeEach(async () => {
    reads = {};
    status = 200;
    g.EventSource = FakeEventSource;
    useFamilyStore.setState({ family: { id: FAMILY, name: "Test" } as Family });
    globalThis.fetch = (async (input: string) => {
      const url = new URL(String(input), "http://x");
      const key = url.searchParams.get("key") ?? url.pathname;
      reads[key] = (reads[key] ?? 0) + 1;
      return new Response(JSON.stringify({ value: null }), { status });
    }) as typeof fetch;
    dom = await domRender();
    environmentManager.setIsServer(() => false);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });
  test.afterEach(async () => {
    await dom.render(null);
    dom.close();
    client.clear();
    environmentManager.setIsServer(() => typeof window === "undefined" || "Deno" in globalThis);
    globalThis.fetch = realFetch;
    globalThis.setInterval = realSetInterval;
    g.EventSource = realSource;
    useFamilyStore.setState({ family: null });
  });

  async function mount() {
    const { useRealtime } = require("../src/hooks/use-realtime") as typeof import("../src/hooks/use-realtime");
    const { useHomeAssistantStatus } = require("../src/hooks/use-home-assistant") as typeof import("../src/hooks/use-home-assistant");
    const { useCameraSettings } = require("../src/hooks/use-cameras") as typeof import("../src/hooks/use-cameras");
    function Screen() {
      useRealtime();
      useHomeAssistantStatus();
      useCameraSettings();
      return null;
    }
    await dom.render(createElement(QueryClientProvider, { client }, createElement(Screen)));
    await until(() => !!reads[SETTINGS_KEYS.homeAssistant] && !!reads[SETTINGS_KEYS.cameras]);
    await dom.wait(50);
  }
  const until = async (ready: () => boolean, ms = 3_000) => {
    for (let waited = 0; !ready() && waited < ms; waited += 25) await dom.wait(25);
  };

  for (const [key, other] of [
    [SETTINGS_KEYS.homeAssistant, SETTINGS_KEYS.cameras],
    [SETTINGS_KEYS.cameras, SETTINGS_KEYS.homeAssistant],
  ]) {
    test(`${key}: read again at once, ${other} is not`, async () => {
      await mount();
      const before = { ...reads };
      await FakeEventSource.last.change(key);
      await until(() => reads[key] > before[key]);
      await dom.wait(100);
      expect(reads[key]).toBe(before[key] + 1);
      expect(reads[other]).toBe(before[other]);
    });
  }

  test("a failed read of the Home Assistant settings is tried again by itself, and a good one is not", async () => {
    // A minute, in 100 ms.
    globalThis.setInterval = ((callback: () => void, ms?: number) =>
      realSetInterval(callback, ms === 60_000 ? 100 : ms)) as typeof setInterval;
    status = 500;
    await mount();
    await until(() => reads[SETTINGS_KEYS.homeAssistant] >= 2);
    expect(reads[SETTINGS_KEYS.homeAssistant]).toBeGreaterThanOrEqual(2);
    status = 200;
    const failed = reads[SETTINGS_KEYS.homeAssistant];
    await until(() => reads[SETTINGS_KEYS.homeAssistant] > failed);
    await dom.wait(50);
    const good = reads[SETTINGS_KEYS.homeAssistant];
    await dom.wait(400);
    expect(reads[SETTINGS_KEYS.homeAssistant]).toBe(good);
  });
});
