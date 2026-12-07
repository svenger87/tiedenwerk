import { test, expect } from "@playwright/test";
import { NextRequest } from "next/server";
import { POST as servicesPost } from "../src/app/api/homeassistant/services/route";
import { SCREEN_SERVICES, screenMayCall } from "../src/lib/ha/allowed-services";
import { ALLOWED_SERVICES as ASSISTANT_SERVICES } from "../src/lib/home/policy";
import { STUB_DB_ORIGIN, STUB_FAMILY, routeDbAnswer, rows, stubCookie, installRouteDbStub } from "./helpers/route-db-stub";

/**
 * The screens' service route forwards only the (domain, service) pairs the
 * screens themselves send (lib/ha/allowed-services.ts). Anything else — a
 * sentence for Home Assistant's conversation agent, an integration's own
 * service that addresses the car by its VIN, a shell or REST command, a scene
 * captured now and replayed later — is refused with 403 SERVICE_NOT_ALLOWED
 * before Home Assistant is contacted and before the family's cars are read.
 * The car guard still applies on top of an allowed call.
 *
 * In process, against the same stand-in database and counting Home Assistant
 * as the car guard's spec.
 */

installRouteDbStub();

const HA = "http://ha.services-allowlist.invalid";
const realFetch = globalThis.fetch;

let upstream: string[] = [];
let vehicleQueries: string[] = [];
let vehicles: Array<{ config: unknown }> = [];

const CAR = {
  locked: "lock.model_y_lock",
  climate_state: "climate.model_y_climate",
  charge_switch_entity: "switch.model_y_charger",
};

test.beforeEach(() => {
  upstream = [];
  vehicleQueries = [];
  vehicles = [{ config: { ...CAR } }];
  rows.settings.push({ family_id: STUB_FAMILY, key: "home_assistant", value: { url: HA, access_token: "long-lived-token" } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = String(input instanceof Request ? input.url : input);
    const url = new URL(href);
    if (url.origin === STUB_DB_ORIGIN && url.pathname.endsWith("/vehicles")) {
      vehicleQueries.push(href);
      return new Response(JSON.stringify(vehicles), { status: 200, headers: { "content-type": "application/json" } });
    }
    const db = routeDbAnswer(input, init);
    if (db) return db;
    upstream.push(href);
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});

test.afterEach(() => {
  globalThis.fetch = realFetch;
});

function serviceCall(body: Record<string, unknown>): Promise<Response> {
  return servicesPost(
    new NextRequest("http://localhost/api/homeassistant/services", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: stubCookie },
      body: JSON.stringify({ family_id: STUB_FAMILY, ...body }),
    }),
  );
}

/** A plain, non-car entity of the domain; `homeassistant.*` takes any entity. */
const entityFor = (domain: string) => (domain === "homeassistant" ? "light.hall" : `${domain}.hall`);

test("every pair the screens send is forwarded for an entity that is not a car's", async () => {
  const pairs = Object.entries(SCREEN_SERVICES).flatMap(([domain, services]) => services.map((service) => [domain, service]));
  expect(pairs.length).toBeGreaterThan(100);
  for (const [domain, service] of pairs) {
    upstream = [];
    // play_media carries what the browse view handed it (see below).
    const service_data = `${domain}.${service}` === "media_player.play_media" ? BROWSED : undefined;
    const res = await serviceCall({ domain, service, entity_id: entityFor(domain), service_data });
    expect(res.status, `${domain}.${service}`).toBe(200);
    expect(upstream, `${domain}.${service}`).toEqual([`${HA}/api/services/${domain}/${service}`]);
  }
});

/** What the media browse view sends for a playable node (player-card.tsx, media.tsx). */
const BROWSED = { media_content_id: "media-source://media_source/local/song.mp3", media_content_type: "music" };

const REFUSED: Array<[string, Record<string, unknown>]> = [
  ["a sentence for the conversation agent", { domain: "conversation", service: "process", service_data: { text: "turn on the Model Y charger" } }],
  ["conversation.reload", { domain: "conversation", service: "reload" }],
  ["an integration's API call addressing the car by VIN", { domain: "tesla_custom", service: "api", service_data: { command: "UNLOCK", parameters: { vin: "5YJ3E1EA7KF000000" } } }],
  ["an integration's unlock by VIN", { domain: "mbapi2020", service: "doors_unlock", service_data: { vin: "W1K0000000000000" } }],
  ["a Python script", { domain: "python_script", service: "unlock_car" }],
  ["a shell command", { domain: "shell_command", service: "open_garage" }],
  ["a REST command", { domain: "rest_command", service: "car_unlock" }],
  ["a pyscript", { domain: "pyscript", service: "unlock_car" }],
  ["capturing the car into a scene", { domain: "scene", service: "create", service_data: { scene_id: "x", snapshot_entities: ["light.hall"] } }],
  ["applying a scene's states", { domain: "scene", service: "apply", service_data: { entities: { "light.hall": "on" } } }],
  ["reloading scenes", { domain: "scene", service: "reload" }],
  ["setting a group's members", { domain: "group", service: "set", service_data: { object_id: "g", entities: "light.hall" } }],
  ["reloading groups", { domain: "group", service: "reload" }],
  ["toggle through the generic pair", { domain: "homeassistant", service: "toggle", entity_id: "light.hall" }],
  ["restarting Home Assistant", { domain: "homeassistant", service: "restart" }],
  ["reloading its config", { domain: "homeassistant", service: "reload_all" }],
  ["updating an entity on demand", { domain: "homeassistant", service: "update_entity", entity_id: "light.hall" }],
  ["a script called by its own name", { domain: "script", service: "good_night" }],
  ["a lock service no screen sends", { domain: "lock", service: "reload" }],
  ["a notify service", { domain: "notify", service: "mobile_app_phone", service_data: { message: "hi" } }],
  ["a prototype property for a domain", { domain: "constructor", service: "turn_on" }],
  ["a prototype property for a service", { domain: "light", service: "constructor" }],
  ["__proto__", { domain: "__proto__", service: "turn_on" }],
];

for (const [what, body] of REFUSED) {
  test(`refused before Home Assistant or the cars: ${what}`, async () => {
    const res = await serviceCall(body);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "SERVICE_NOT_ALLOWED" });
    expect(upstream).toEqual([]);
    expect(vehicleQueries).toEqual([]);
  });
}

test("the car guard still holds for an allowed pair", async () => {
  const res = await serviceCall({ domain: "switch", service: "turn_on", entity_id: "switch.model_y_charger" });
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: "VEHICLE_CONTROL_OFF" });
  expect(upstream).toEqual([]);
  expect(vehicleQueries.length).toBeGreaterThan(0);
});

test("screenMayCall reads only its own entries, never the prototype's", () => {
  expect(screenMayCall("light", "turn_on")).toBe(true);
  for (const [domain, service] of [
    ["light", "toString"],
    ["toString", "turn_on"],
    ["hasOwnProperty", "x"],
    ["light", "__proto__"],
    ["", ""],
  ]) {
    expect(screenMayCall(domain, service), `${domain}.${service}`).toBe(false);
  }
  expect(Object.isFrozen(SCREEN_SERVICES)).toBe(true);
  for (const list of Object.values(SCREEN_SERVICES)) expect(Object.isFrozen(list)).toBe(true);
});

/*
  The assistant's own allowlist (lib/home/policy.ts) takes its domain from the
  entity id, so it can never name `homeassistant`, `conversation`, an
  integration's domain or any other service that reaches the car without
  naming it. It must stay no wider than the screens' list, apart from `toggle`
  on four entity domains: it names its entity, so the car guard sees it, and
  the assistant's direct and confirmed paths both run that guard.
*/
const ASSISTANT_ONLY = ["fan.toggle", "input_boolean.toggle", "light.toggle", "switch.toggle"];

test("the assistant may call nothing the screens may not, but toggle on an entity", () => {
  const assistant = Object.entries(ASSISTANT_SERVICES).flatMap(([domain, services]) =>
    Object.keys(services).map((service) => `${domain}.${service}`),
  );
  expect(assistant.length).toBeGreaterThan(30);
  const wider = assistant.filter((pair) => {
    const [domain, service] = pair.split(".");
    return !screenMayCall(domain, service);
  });
  expect(wider.sort()).toEqual(ASSISTANT_ONLY);
});

/*
  media_player.play_media takes whatever content the integration makes of it.
  Alexa Media Player reads media_content_type "custom" as a sentence spoken to
  Alexa ("turn on the Model Y climate"), "routine" as a routine to run and
  "sequence" as a command — a car command that names no entity. The screens
  only ever send what the browse view produced, so only that shape passes.
*/
test.describe("play_media: only what the browse view hands over", () => {
  const playMedia = (service_data: unknown) =>
    serviceCall({ domain: "media_player", service: "play_media", entity_id: "media_player.echo", service_data });

  async function refused(service_data: unknown) {
    upstream = [];
    vehicleQueries = [];
    const res = await playMedia(service_data);
    expect(res.status, JSON.stringify(service_data)).toBe(403);
    expect(await res.json()).toEqual({ error: "SERVICE_NOT_ALLOWED" });
    expect(upstream).toEqual([]);
    expect(vehicleQueries).toEqual([]);
  }

  test("an Alexa custom command is refused, nothing reaches Home Assistant", async () => {
    await refused({ media_content_id: "turn on the Model Y climate", media_content_type: "custom" });
  });

  test("routines, sequences, and any type the browse does not produce are refused", async () => {
    for (const media_content_type of ["routine", "sequence", "CUSTOM", "Custom", "skill", "AMAZON_MUSIC", "tts", " ", "constructor", "__proto__"]) {
      await refused({ media_content_id: "Alexa.Weather.Play", media_content_type });
    }
  });

  test("a missing, malformed or padded payload is refused", async () => {
    await refused(undefined);
    await refused({});
    await refused({ media_content_id: "x" });
    await refused({ media_content_type: "music" });
    await refused({ media_content_id: "", media_content_type: "music" });
    await refused({ media_content_id: 5, media_content_type: "music" });
    await refused({ media_content_id: "x", media_content_type: ["music"] });
    // Keys the browse view never sends: extra, announce, enqueue, HA's newer `media` form.
    await refused({ ...BROWSED, extra: { title: "x" } });
    await refused({ ...BROWSED, announce: true });
    await refused({ ...BROWSED, enqueue: "play" });
    await refused({ media: { media_content_id: "x", media_content_type: "custom" } });
  });

  test("text-to-speech by content id is refused: the browse view never builds a message", async () => {
    await refused({ media_content_id: "media-source://tts/cloud?message=turn+on+the+climate", media_content_type: "music" });
    await refused({ media_content_id: "MEDIA-SOURCE://TTS/google_translate?message=x", media_content_type: "audio/mpeg" });
  });

  test("the household's players' own browse types are forwarded (radio, clips, mixed, photos, podcast episodes, Ogg)", async () => {
    for (const [media_content_id, media_content_type] of [
      ["s24896", "station"],
      ["clip-1", "clip"],
      ["mix-1", "mixed"],
      ["ph-1", "photo"],
      ["pe-1", "podcast_episode"],
      ["media-source://media_source/local/song.ogg", "application/ogg"],
    ]) {
      upstream = [];
      const res = await playMedia({ media_content_id, media_content_type });
      expect(res.status, media_content_type).toBe(200);
      expect(upstream, media_content_type).toEqual([`${HA}/api/services/media_player/play_media`]);
    }
  });

  test("an empty content type is forwarded: HEOS browse nodes carry \"\"", async () => {
    upstream = [];
    const res = await playMedia({ media_content_id: "heos://favorite/1", media_content_type: "" });
    expect(res.status).toBe(200);
    expect(upstream).toEqual([`${HA}/api/services/media_player/play_media`]);
  });

  test("what the browse view produces is forwarded", async () => {
    for (const [media_content_id, media_content_type] of [
      ["media-source://media_source/local/song.mp3", "music"],
      ["media-source://media_source/local/song.mp3", "audio/mpeg"],
      ["media-source://radio_browser/abc", "audio/aac"],
      ["spotify:playlist:37i9dQZF1DXcBWIGoYBM5M", "spotify://playlist"],
      ["FV:2/14", "favorite_item_id"],
      ["A:ALBUM/Abbey Road", "album"],
      ["library://artist/42", "artist"],
      ["1234", "playlist"],
      ["http://radio.example/stream", "url"],
      ["9", "channel"],
      ["podcast-1", "podcast"],
      ["vid-1", "video"],
      ["ep-1", "episode"],
      ["mv-1", "movie"],
      ["tr-1", "track"],
    ]) {
      upstream = [];
      const res = await playMedia({ media_content_id, media_content_type });
      expect(res.status, media_content_type).toBe(200);
      expect(upstream, media_content_type).toEqual([`${HA}/api/services/media_player/play_media`]);
    }
  });
});
