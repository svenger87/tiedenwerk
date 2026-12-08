import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement, type ComponentProps } from "react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider, environmentManager } from "@tanstack/react-query";
import en from "../messages/en.json";
import { useFamilyStore } from "../src/stores/family-store";
import { HA_TOKEN_REJECTED } from "../src/lib/ha-connection";
import { SAFETY_ALERT_CLASSES, isSafetyAlert, safetyAlertsOn, toneFor } from "../src/lib/ha/domains";
import { screensaverAllowed } from "../src/lib/screensaver-gate";
import { SETTINGS_KEYS } from "../src/lib/settings-keys";
import { isSafetyBannerSkipPath } from "../src/lib/constants";
import { domRender, type DomRender } from "./helpers/dom-render";
import type { CatalogueItem, Family, Room } from "../src/types/database";
import type { HAEntity } from "../src/types/home-assistant";

/*
  The live safety banner: every smoke, leak, gas and CO binary sensor Home
  Assistant reports as `on` puts a line at the top of every screen, wakes the
  screen from the screensaver, and goes away by itself when the sensor clears.
  It rides in the family's one poll (`["ha-states", familyId]`), never a poll
  of its own, and the family can switch it off (`ha_safety_alerts`, on when
  missing).

  The rules are pure and driven directly; the hook and the banner render for
  real in jsdom over stubbed endpoints, so every claim is checked by what is on
  screen and by the requests that go out.
*/

const FAMILY = "fam-ha-safety";
const SRC = join(__dirname, "..", "src");
const read = (...parts: string[]) => readFileSync(join(SRC, ...parts), "utf8");
const safety = en.homeAutomation.safety;

const state = (id: string, value: string, attributes: Record<string, unknown> = {}, lastChanged = "2026-12-08T10:00:00Z"): HAEntity => ({
  entity_id: id,
  domain: id.split(".")[0],
  name: (attributes.friendly_name as string | undefined) ?? id,
  state: value,
  attributes: { friendly_name: id, ...attributes },
  last_changed: lastChanged,
});

const room = (id: string, name: string): Room => ({
  id,
  name,
  position: 0,
  family_id: FAMILY,
  icon: null,
  color: null,
  created_at: "",
  updated_at: "",
});

const row = (id: string, name: string, over: Partial<CatalogueItem> = {}): CatalogueItem => ({
  id,
  name,
  kind: "ha_entity",
  entity_id: null,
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

test.describe("which sensors raise the banner", () => {
  test("one list of four classes, which the tile's alert tone and the banner read too", () => {
    expect([...SAFETY_ALERT_CLASSES]).toEqual(["smoke", "moisture", "gas", "carbon_monoxide"]);
    // The banner reads the list; it does not keep a copy.
    const banner = read("components", "home-assistant", "safety-banner.tsx");
    expect(banner).not.toMatch(/"(smoke|moisture|gas|carbon_monoxide)"/);
    expect(read("hooks", "use-safety-alerts.ts")).toMatch(/deviceClass: SafetyAlertClass;/);
    const domains = read("lib", "ha", "domains.ts");
    expect(domains).toMatch(/\[\.\.\.SAFETY_ALERT_CLASSES, "safety", "problem"\]/);
    // The tone keeps its two extra classes.
    for (const dc of ["safety", "problem", ...SAFETY_ALERT_CLASSES]) {
      expect(toneFor({ entity_id: "binary_sensor.x", state: "on", attributes: { device_class: dc } }), dc).toBe("alert");
    }
  });

  for (const dc of ["smoke", "moisture", "gas", "carbon_monoxide"]) {
    test(`a ${dc} sensor that is on is an alert`, () => {
      expect(isSafetyAlert({ entity_id: "binary_sensor.x", state: "on", attributes: { device_class: dc } })).toBe(true);
    });
  }

  test("off, unavailable and unknown are not; nor is a door, a problem or a sensor.*", () => {
    for (const s of ["off", "unavailable", "unknown", ""]) {
      expect(isSafetyAlert({ entity_id: "binary_sensor.x", state: s, attributes: { device_class: "smoke" } }), s).toBe(false);
    }
    expect(isSafetyAlert({ entity_id: "binary_sensor.x", state: "on", attributes: { device_class: "door" } })).toBe(false);
    expect(isSafetyAlert({ entity_id: "binary_sensor.x", state: "on", attributes: { device_class: "problem" } })).toBe(false);
    expect(isSafetyAlert({ entity_id: "binary_sensor.x", state: "on", attributes: {} })).toBe(false);
    expect(isSafetyAlert({ entity_id: "sensor.x", state: "on", attributes: { device_class: "gas" } })).toBe(false);
  });

  test("the setting: missing is on, only false is off", () => {
    expect(SETTINGS_KEYS.haSafetyAlerts).toBe("ha_safety_alerts");
    expect(safetyAlertsOn(undefined)).toBe(true);
    expect(safetyAlertsOn(null)).toBe(true);
    expect(safetyAlertsOn(true)).toBe(true);
    expect(safetyAlertsOn(false)).toBe(false);
  });
});

const IDLE = { isIdle: true, skipPath: false, handheld: false, ringingTimer: false, takeoverMessage: false, pendingAssistantActions: 0 };

test.describe("the screensaver", () => {
  const idle = IDLE;

  test("a live alert keeps it off, the way a ringing timer does", () => {
    expect(screensaverAllowed(idle)).toBe(true);
    expect(screensaverAllowed({ ...idle, safetyAlert: false })).toBe(true);
    expect(screensaverAllowed({ ...idle, safetyAlert: true })).toBe(false);
  });

  test("the provider passes the alerts in, and puts the banner above every page", () => {
    const providers = read("app", "providers.tsx");
    expect(providers).toMatch(/safetyAlert: [^,\n]*safety[^,\n]*alerts\.length > 0/);
    expect(providers).toContain("<SafetyBanner");
    // Everywhere but joining and setting up: not tied to where the screensaver is skipped.
    expect(providers).toMatch(/useSafetyAlerts\(\{ enabled: !isSafetyBannerSkipPath\(pathname\) \}\)/);
    expect(providers).toMatch(/isSafetyBannerSkipPath\(pathname\) \? null : <SafetyBanner \/>/);
    expect(providers).not.toMatch(/isScreensaverSkipPath\(pathname\) \? null : <SafetyBanner/);
  });
});

test.describe("where the banner shows", () => {
  test("everywhere but joining and setting up, their sub-pages included", () => {
    for (const path of ["/join", "/join/abc", "/setup", "/setup/people"]) expect(isSafetyBannerSkipPath(path), path).toBe(true);
    // Settings, games and the shopping app skip the screensaver; a smoke alarm is not hidden there.
    for (const path of ["/", "/settings", "/settings/catalogue", "/games", "/games/memory", "/einkaufen", "/calendar", "/joiner", "/setups"]) {
      expect(isSafetyBannerSkipPath(path), path).toBe(false);
    }
  });
});

test.describe("useSafetyAlerts and the banner", () => {
  let dom: DomRender;
  let client: QueryClient;
  let mounted = false;
  let familyStates: number;
  let requests: string[];
  let states: HAEntity[];
  let statesStatus: number;
  let statesCode: string | undefined;
  /** The ha_safety_alerts row; undefined = none saved. */
  let safetySetting: unknown;
  let catalogue: CatalogueItem[];
  let haConnected: boolean;
  const realFetch = globalThis.fetch;
  const intlProps: Omit<ComponentProps<typeof NextIntlClientProvider>, "children"> = {
    locale: "en",
    messages: en,
    timeZone: "UTC",
    now: new Date("2026-12-08T10:05:00Z"),
  };

  const SMOKE = state("binary_sensor.kitchen_smoke", "on", { device_class: "smoke", friendly_name: "Kitchen detector" }, "2026-12-08T10:02:00Z");
  const LEAK = state("binary_sensor.washer_leak", "on", { device_class: "moisture", friendly_name: "Washer leak" }, "2026-12-08T10:00:00Z");
  const DOOR = state("binary_sensor.front_door", "on", { device_class: "door", friendly_name: "Front door" });
  const LAMP = state("light.kitchen", "on", { supported_color_modes: ["onoff"] });

  test.beforeEach(() => {
    familyStates = 0;
    requests = [];
    states = [SMOKE, LEAK, DOOR, LAMP];
    statesStatus = 200;
    statesCode = undefined;
    safetySetting = undefined;
    haConnected = true;
    catalogue = [
      row("c-lamp", "Kitchen lamp", { entity_id: "light.kitchen", room_id: "r-kitchen" }),
      // The smoke detector is in the catalogue, under its own name and room.
      row("c-smoke", "Smoke alarm", { entity_id: "binary_sensor.kitchen_smoke", room_id: "r-kitchen" }),
    ];
    useFamilyStore.setState({ family: { id: FAMILY, name: "Test" } as Family });
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const url = String(input);
      requests.push(url);
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      if (url.startsWith("/api/settings")) {
        if ((init?.method ?? "GET").toUpperCase() === "DELETE") {
          haConnected = false;
          return json({ success: true });
        }
        return json({ value: haConnected ? { url: "http://ha.local:8123", access_token: "••••" } : null });
      }
      if (url.startsWith("/api/rooms")) return json({ rooms: [room("r-kitchen", "Kitchen")] });
      if (url.startsWith("/api/catalogue")) return json({ items: catalogue });
      if (url.startsWith("/api/vehicles")) return json({ vehicles: [] });
      if (url.includes("/api/session/token")) {
        return json({ token: "family-token", expiresAt: Math.floor(Date.now() / 1000) + 3600, session: "ok" });
      }
      // useSetting reads straight from PostgREST.
      if (url.includes("/rest/v1/settings")) {
        const one = new Headers(init?.headers).get("Accept")?.includes("vnd.pgrst.object");
        const rows = url.includes("ha_safety_alerts") && safetySetting !== undefined ? [{ value: safetySetting }] : [];
        return one ? (rows[0] ? json(rows[0]) : json({ code: "PGRST116" }, 406)) : json(rows);
      }
      if (url.startsWith("/api/homeassistant/family-states")) {
        familyStates++;
        return statesStatus === 200
          ? json({ entities: states, fetchedAt: "2026-12-08T10:05:00.000Z" })
          : json({ error: "Failed to connect to Home Assistant", ...(statesCode && { code: statesCode }) }, statesStatus);
      }
      return json({ error: "not stubbed" }, 404);
    }) as typeof fetch;
  });

  test.afterEach(async () => {
    if (mounted) {
      await dom.render(null);
      await dom.wait(10);
      dom.close();
      client.clear();
      environmentManager.setIsServer(() => typeof window === "undefined" || "Deno" in globalThis);
      mounted = false;
    }
    globalThis.fetch = realFetch;
    useFamilyStore.setState({ family: null });
  });

  type Mod = {
    hook: typeof import("../src/hooks/use-safety-alerts");
    banner: typeof import("../src/components/home-assistant/safety-banner");
    fab: typeof import("../src/components/floating-lights-fab");
    rooms: typeof import("../src/hooks/use-ha-rooms");
    ha: typeof import("../src/hooks/use-home-assistant");
  };

  async function mount(build: (m: Mod) => ReturnType<typeof createElement>[]) {
    dom = await domRender();
    mounted = true;
    environmentManager.setIsServer(() => false);
    // Radix decides at load time whether layout effects run; loaded again with a document present.
    for (const key of Object.keys(require.cache)) {
      if (/[\\/]@radix-ui[\\/]|[\\/]src[\\/](components|hooks)[\\/]/.test(key)) delete require.cache[key];
    }
    const m: Mod = {
      hook: require("../src/hooks/use-safety-alerts"),
      banner: require("../src/components/home-assistant/safety-banner"),
      fab: require("../src/components/floating-lights-fab"),
      rooms: require("../src/hooks/use-ha-rooms"),
      ha: require("../src/hooks/use-home-assistant"),
    };
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await dom.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(NextIntlClientProvider, intlProps as ComponentProps<typeof NextIntlClientProvider>, ...build(m)),
      ),
    );
    await dom.wait(50);
  }

  const probe = (m: Mod) =>
    createElement(
      function Probe() {
        const r = m.hook.useSafetyAlerts();
        return createElement("pre", { "data-probe": "alerts" }, JSON.stringify(r));
      },
      { key: "probe" },
    );
  const seen = (): { alerts: Array<Record<string, string>>; stale: boolean } | null => {
    const el = dom.document.querySelector('[data-probe="alerts"]');
    return el ? JSON.parse(el.textContent ?? "null") : null;
  };
  const until = async (ready: () => boolean) => {
    for (let waited = 0; !ready() && waited < 2_000; waited += 25) await dom.wait(25);
  };
  const refetch = () => act(async () => void (await client.refetchQueries({ queryKey: ["ha-states", FAMILY] })));
  const banner = () => dom.document.querySelector('[data-testid="safety-banner"]');
  const click = (el: Element) => act(async () => void (el as HTMLElement).click());

  test("two alerts, in the order they went on, named by the catalogue when it can", async () => {
    await mount((m) => [probe(m)]);
    await until(() => (seen()?.alerts.length ?? 0) === 2);
    expect(seen()).toEqual({
      alerts: [
        { entityId: "binary_sensor.washer_leak", name: "Washer leak", deviceClass: "moisture", since: "2026-12-08T10:00:00Z" },
        { entityId: "binary_sensor.kitchen_smoke", name: "Smoke alarm", deviceClass: "smoke", room: "Kitchen", since: "2026-12-08T10:02:00Z" },
      ],
      stale: false,
    });
  });

  test("one clears: one is left; a failed poll keeps them, unconfirmed; an empty answer clears them", async () => {
    await mount((m) => [probe(m)]);
    await until(() => (seen()?.alerts.length ?? 0) === 2);

    states = [SMOKE, { ...LEAK, state: "off" }, DOOR];
    await refetch();
    await until(() => seen()?.alerts.length === 1);
    expect(seen()?.alerts.map((a) => a.entityId)).toEqual(["binary_sensor.kitchen_smoke"]);
    expect(seen()?.stale).toBe(false);

    statesStatus = 500;
    await refetch();
    await until(() => seen()?.stale === true);
    expect(seen()?.alerts.map((a) => a.entityId)).toEqual(["binary_sensor.kitchen_smoke"]);
    expect(seen()?.stale).toBe(true);

    statesStatus = 200;
    states = [];
    await refetch();
    await until(() => seen()?.alerts.length === 0);
    expect(seen()).toEqual({ alerts: [], stale: false });
  });

  test("a refused token keeps the alerts and says they are not confirmed", async () => {
    await mount((m) => [probe(m)]);
    await until(() => (seen()?.alerts.length ?? 0) === 2);
    statesStatus = 502;
    statesCode = HA_TOKEN_REJECTED;
    await refetch();
    await until(() => seen()?.stale === true);
    expect(seen()?.alerts).toHaveLength(2);
  });

  test("disconnecting Home Assistant during an alert clears it, and the screensaver may come back", async () => {
    let disconnect: (() => Promise<unknown>) | null = null;
    await mount((m) => [
      createElement(
        function Probe() {
          const r = m.hook.useSafetyAlerts();
          const d = m.ha.useDisconnectHomeAssistant();
          disconnect = () => d.mutateAsync();
          const gate = screensaverAllowed({ ...IDLE, safetyAlert: r.alerts.length > 0 });
          return createElement("pre", { "data-probe": "alerts" }, JSON.stringify({ ...r, gate }));
        },
        { key: "probe" },
      ),
    ]);
    await until(() => (seen()?.alerts.length ?? 0) === 2);
    expect((seen() as unknown as { gate: boolean }).gate).toBe(false);
    await act(async () => void (await disconnect!()));
    await until(() => seen()?.alerts.length === 0);
    expect(seen()?.alerts).toEqual([]);
    expect((seen() as unknown as { gate: boolean }).gate).toBe(true);
    // Nothing cached is left for another reader to raise it again.
    expect(client.getQueryData(["ha-states", FAMILY])).toBeUndefined();
  });

  test("the banner: what went off and where, how long ago, no close button, and a tap opens the sensor", async () => {
    await mount((m) => [createElement(m.banner.SafetyBanner, { key: "banner" })]);
    await until(() => banner() !== null);
    const el = banner()!;
    expect(el.getAttribute("role")).toBe("alert");
    const lines = Array.from(el.querySelectorAll<HTMLButtonElement>("[data-safety-line]"));
    expect(lines).toHaveLength(2);
    expect(lines[0].textContent).toContain(safety.kind.moisture);
    expect(lines[0].textContent).toContain("Washer leak");
    expect(lines[1].textContent).toContain(safety.kind.smoke);
    expect(lines[1].textContent).toContain("Smoke alarm");
    expect(lines[1].textContent).toContain("Kitchen");
    // Went on three minutes before "now".
    expect(lines[1].textContent).toMatch(/3 minutes ago/);
    expect(el.textContent).not.toContain(safety.stale);
    // Nothing closes it but the sensor clearing.
    const buttons = Array.from(el.querySelectorAll("button")).filter((b) => !b.hasAttribute("data-safety-line"));
    expect(buttons).toEqual([]);
    expect(el.querySelector('[aria-label*="lose" i], [aria-label*="ismiss" i]')).toBeNull();

    await click(lines[1]);
    await until(() => dom.document.querySelectorAll('[role="dialog"]').length > 0);
    const sheet = dom.document.querySelector('[role="dialog"]');
    expect(sheet, "the detail sheet").not.toBeNull();
    expect(sheet!.textContent).toContain("Smoke alarm");
    expect(sheet!.textContent).toContain("Kitchen");
  });

  test("not confirmed: the banner says Home Assistant isn't reachable", async () => {
    await mount((m) => [createElement(m.banner.SafetyBanner, { key: "banner" })]);
    await until(() => banner() !== null);
    statesStatus = 500;
    await refetch();
    await until(() => (banner()?.textContent ?? "").includes(safety.stale));
    expect(banner()!.textContent).toContain(safety.stale);
    expect(banner()!.querySelectorAll("[data-safety-line]")).toHaveLength(2);
  });

  test("nothing on: no banner", async () => {
    states = [{ ...SMOKE, state: "off" }, DOOR, LAMP];
    await mount((m) => [createElement(m.banner.SafetyBanner, { key: "banner" }), probe(m)]);
    await until(() => familyStates > 0 && seen() !== null);
    await dom.wait(100);
    expect(banner()).toBeNull();
  });

  test("switched off: no banner, and the family's poll is not asked", async () => {
    safetySetting = false;
    await mount((m) => [createElement(m.banner.SafetyBanner, { key: "banner" }), probe(m)]);
    await dom.wait(300);
    expect(banner()).toBeNull();
    expect(seen()).toEqual({ alerts: [], stale: false });
    expect(familyStates).toBe(0);
  });

  test("without Home Assistant connected, the safety switch is not even read", async () => {
    haConnected = false;
    await mount((m) => [probe(m)]);
    await until(() => requests.some((u) => u.startsWith("/api/settings")));
    await dom.wait(300);
    expect(requests.filter((u) => u.includes(SETTINGS_KEYS.haSafetyAlerts))).toEqual([]);
    expect(familyStates).toBe(0);
  });

  test("with Home Assistant connected, the safety switch is read once", async () => {
    await mount((m) => [probe(m)]);
    await until(() => (seen()?.alerts.length ?? 0) === 2);
    expect(requests.filter((u) => u.includes(SETTINGS_KEYS.haSafetyAlerts))).toHaveLength(1);
  });

  test("settings that cannot be read (the route's 500) keep the alerts, not confirmed, never all clear", async () => {
    await mount((m) => [probe(m)]);
    await until(() => (seen()?.alerts.length ?? 0) === 2);
    statesStatus = 500;
    await refetch();
    await until(() => seen()?.stale === true);
    expect(seen()?.alerts).toHaveLength(2);
    expect(seen()?.stale).toBe(true);
  });

  test("the banner sits above dialogs and sheets (z-50) while it has a line", async () => {
    await mount((m) => [createElement(m.banner.SafetyBanner, { key: "banner" })]);
    await until(() => banner() !== null);
    const z = /(?:^|\s)z-\[(\d+)\](?:\s|$)/.exec(banner()!.className);
    expect(z, banner()!.className).not.toBeNull();
    expect(Number(z![1])).toBeGreaterThan(50);
    expect(Number(z![1]), "under the assistant prompt (90) and the screensaver (100)").toBeLessThan(90);
  });

  test("not asked where it is not wanted (enabled: false)", async () => {
    await mount((m) => [
      createElement(
        function Off() {
          return createElement("pre", null, JSON.stringify(m.hook.useSafetyAlerts({ enabled: false })));
        },
        { key: "off" },
      ),
    ]);
    await dom.wait(300);
    expect(familyStates).toBe(0);
  });

  test("the banner, the room screen's reader and the Home menu share one request", async () => {
    await mount((m) => [
      createElement(m.banner.SafetyBanner, { key: "banner" }),
      createElement(m.fab.FloatingLightsFab, { key: "fab" }),
      createElement(
        function RoomScreen() {
          const r = m.rooms.useHaRooms();
          return createElement("pre", null, String(r.stateByEntity.size));
        },
        { key: "rooms" },
      ),
    ]);
    await until(() => banner() !== null);
    await dom.wait(300);
    expect(familyStates).toBe(1);
    expect(requests.filter((u) => u.startsWith("/api/homeassistant/") && !u.startsWith("/api/homeassistant/family-states"))).toEqual([]);
  });
});
