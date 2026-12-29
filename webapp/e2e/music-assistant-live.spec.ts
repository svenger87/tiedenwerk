import { test, expect } from "@playwright/test";
import { NextRequest } from "next/server";
import { GET } from "../src/app/api/realtime/route";
import { RealtimeHub } from "../src/lib/realtime/hub";
import { MUSIC_TIMES, MusicLive } from "../src/plugins/media/server/live";
import { disconnect } from "../src/plugins/media/server/socket";
import { listPlayers } from "../src/plugins/media/server/service";
import { MusicStandIn } from "./helpers/music-stand-in";
import { SESSION_ROW, STUB_FAMILY, installRouteDbStub, routeDbAnswer, rows, stubCookie } from "./helpers/route-db-stub";

/**
 * The server's live link to Music Assistant: what a change there puts on the
 * streams of the family's screens, and when the connection is there at all.
 */

installRouteDbStub();

const OTHER = "c1a0de00-5e55-4000-8000-0000000fa002";
const holder = globalThis as unknown as { __tiedenwerkRealtimeHub?: RealtimeHub; __tiedenwerkMusicLive?: MusicLive };
const before = { ...holder };
const { fetch: realFetch, setTimeout: realSetTimeout } = globalThis;
const pause = (ms: number) => new Promise((r) => realSetTimeout(r, ms));

let players: { id: string; family_id: string; driver: string; nickname: string; config: object }[];
let servers: MusicStandIn[];
let hub: RealtimeHub;
let notify: (payload: string) => void;
let abort: AbortController;

test.beforeEach(() => {
  players = [];
  servers = [];
  abort = new AbortController();
  hub = holder.__tiedenwerkRealtimeHub = new RealtimeHub(async (handlers) => {
    notify = handlers.onNotify;
    return { ping: async () => {}, end: async () => {} };
  });
  holder.__tiedenwerkMusicLive = new MusicLive(() => hub, { ...MUSIC_TIMES, linger: 100 });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname.endsWith("/media_players")) {
      const family = url.searchParams.get("family_id")?.slice(3);
      return Response.json(players.filter((p) => p.family_id === family));
    }
    const answer = routeDbAnswer(input, init);
    if (!answer) throw new Error("unexpected request");
    return answer;
  }) as typeof fetch;
});
test.afterEach(async () => {
  abort.abort();
  await pause(150);
  for (const family of [STUB_FAMILY, OTHER]) disconnect(family);
  for (const server of servers) await server.stop();
  SESSION_ROW.family_id = STUB_FAMILY;
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realSetTimeout;
  holder.__tiedenwerkRealtimeHub = before.__tiedenwerkRealtimeHub;
  holder.__tiedenwerkMusicLive = before.__tiedenwerkMusicLive;
});

const row = (id: string, family_id = STUB_FAMILY, server_id = "stand-in") => ({
  id: "row-" + id, family_id, driver: "music_assistant", nickname: id, config: { player_id: id, server_id },
});
function connectTo(server: MusicStandIn, family_id = STUB_FAMILY) {
  rows.integration_secrets = rows.integration_secrets.filter((r) => r.family_id !== family_id);
  rows.integration_secrets.push({ family_id, key: "music_assistant", value: { url: server.url, token: "good" } });
}
async function server(id = "stand-in", port = 0) {
  const made = await new MusicStandIn(id).start("127.0.0.1", port);
  servers.push(made);
  return made;
}
/** One family with a speaker that plays. */
async function house() {
  const music = await server();
  music.add("kitchen");
  players.push(row("kitchen"));
  connectTo(music);
  return music;
}
/** A screen's stream: `media()` is what it was told about its players, in order. */
async function screen(family = STUB_FAMILY) {
  SESSION_ROW.family_id = family;
  const leave = new AbortController();
  const response = await GET(
    new NextRequest("http://localhost/api/realtime", {
      headers: { cookie: stubCookie }, signal: AbortSignal.any([abort.signal, leave.signal]),
    }),
  );
  let text = "";
  void (async () => {
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read()) text += part.value;
  })().catch(() => {});
  const all = () =>
    [...text.matchAll(/event: (\w+)\ndata: (.*)\n\n/g)].map(([, name, data]) => ({ name, data: JSON.parse(data) }));
  const media = () => all().filter((m) => m.name === "media").map((m) => m.data);
  return {
    text: () => text,
    media,
    first: () => media().at(-1)?.players[0],
    live: () => all().filter((m) => m.name === "media_live").map((m) => m.data.up),
    leave: () => leave.abort(),
  };
}
/** The same once the first reading has arrived and nothing more is on its way. */
async function settled(family = STUB_FAMILY) {
  const s = await screen(family);
  await expect.poll(() => s.live()).toEqual([true]);
  await pause(400);
  return s;
}

test("a change at the server is on the stream, as the states route would answer it", async () => {
  const music = await house();
  const s = await settled();
  music.play("kitchen", "Regen", 0);
  const at = Date.now();
  music.emit("player_updated", "kitchen");
  await expect.poll(() => s.first()?.title, { intervals: [10] }).toBe("Regen");
  expect(Date.now() - at).toBeLessThan(600);
  expect(s.media().at(-1).players).toEqual(JSON.parse(JSON.stringify(await listPlayers(STUB_FAMILY, false))).players);
  // A screen that connects later is told at once, and asks the server nothing.
  const { reads } = music;
  const second = await screen();
  await expect.poll(() => second.first()?.title).toBe("Regen");
  expect(second.live()).toEqual([true]);
  expect(music.reads).toBe(reads);
  expect(music.connections).toBe(1);
  expect(s.text() + second.text()).not.toMatch(/good|127\.0\.0\.1/);
});

test("fifty steps of a volume drag are a few readings, and the last one arrives", async () => {
  const music = await house();
  const s = await settled();
  const [reads, told] = [music.reads, s.media().length];
  for (let step = 1; step <= 50; step++) {
    music.set("kitchen", { volume_level: 20 + step });
    music.emit("player_updated", "kitchen");
    await pause(20);
  }
  await expect.poll(() => s.first()?.volume).toBe(0.7);
  await pause(400);
  // One about every 300 ms, for a drag of a good second; more only on a slow machine.
  expect(music.reads - reads).toBeGreaterThan(1);
  expect(music.reads - reads).toBeLessThan(12);
  expect(s.media().length - told).toBeLessThanOrEqual(music.reads - reads);
});

test("time going by is neither read nor told, a jump in the song is", async () => {
  const music = await house();
  const s = await settled();
  const [reads, told] = [music.reads, s.media().length];
  for (let i = 0; i < 10; i++) {
    music.emit("queue_time_updated", "kitchen", 10 + i);
    await pause(60);
  }
  await pause(300);
  expect(music.reads).toBe(reads);
  // An update that only says the time is where every screen counts it to be.
  const media = music.players[0].current_media as { elapsed_time: number; elapsed_time_last_updated: number };
  const now = Date.now() / 1000;
  music.play("kitchen", "Morgenlicht", media.elapsed_time + now - media.elapsed_time_last_updated, now);
  music.emit("player_updated", "kitchen");
  await expect.poll(() => music.reads).toBe(reads + 1);
  await pause(100);
  expect(s.media()).toHaveLength(told);

  music.play("kitchen", "Morgenlicht", 300);
  music.emit("player_updated", "kitchen");
  await expect.poll(() => s.media().length).toBe(told + 1);
  expect(s.first().position).toBe(300);
});

test("a changed queue is named, whether its place or its songs changed", async () => {
  const music = await house();
  const s = await settled();
  const told = s.media().length;
  music.emit("queue_items_updated", "kitchen");
  await expect.poll(() => s.media().length).toBe(told + 1);
  expect(s.media().at(-1).queues).toEqual(["row-kitchen"]);
  music.queues = music.queues.map((q) => ({ ...q, current_index: 1 }));
  music.emit("queue_updated", "kitchen");
  await expect.poll(() => s.media().length).toBe(told + 2);
  expect(s.media().at(-1).queues).toEqual(["row-kitchen"]);
  music.set("kitchen", { volume_level: 50 });
  music.emit("player_updated", "kitchen");
  await expect.poll(() => s.media().length).toBe(told + 3);
  expect(s.media().at(-1).queues).toEqual([]);
});

test("a lost connection is said at once, and the way back is found without a screen asking", async () => {
  const music = await house();
  const s = await settled();
  const { port } = music;
  await music.stop();
  await expect.poll(() => s.live(), { intervals: [10], timeout: 1_000 }).toEqual([true, false]);
  await expect.poll(() => s.first()).toEqual({
    id: "row-kitchen", name: "kitchen", driver: "music_assistant", status: "unavailable", capabilities: [],
  });
  servers = [];
  const back = await server("stand-in", port);
  back.add("kitchen");
  back.play("kitchen", "Heimweg", 5);
  await expect.poll(() => s.live(), { timeout: 10_000 }).toEqual([true, false, true]);
  await expect.poll(() => s.first()?.title).toBe("Heimweg");
});

test("two families hear their own server and nothing of the other's", async () => {
  const mine = await house();
  const theirs = await server("other");
  theirs.add("study");
  players.push(row("study", OTHER, "other"));
  connectTo(theirs, OTHER);
  const a = await settled();
  const b = await settled(OTHER);
  const told = a.media().length;
  theirs.play("study", "Geheim", 0);
  theirs.emit("player_updated", "study");
  await expect.poll(() => b.first()?.title).toBe("Geheim");
  await theirs.stop();
  servers = [mine];
  await expect.poll(() => b.live()).toEqual([true, false]);
  expect(a.media()).toHaveLength(told);
  expect(a.live()).toEqual([true]);
  expect(a.text()).not.toMatch(/Geheim|study/);
  expect(b.text()).not.toContain("kitchen");
});

test("another address is followed at once, and a removed one is let go", async () => {
  const old = await house();
  const s = await settled();
  const next = await server();
  next.add("kitchen");
  next.play("kitchen", "Umzug", 0);
  connectTo(next);
  // What the settings route calls after it has stored the new address.
  disconnect(STUB_FAMILY);
  await expect.poll(() => s.first()?.title).toBe("Umzug");
  await expect.poll(() => old.open).toBe(0);
  next.play("kitchen", "Danach", 0);
  next.emit("player_updated", "kitchen");
  await expect.poll(() => s.first()?.title).toBe("Danach");

  rows.integration_secrets = [];
  disconnect(STUB_FAMILY);
  await expect.poll(() => s.live().at(-1)).toBe(false);
  await expect.poll(() => next.open).toBe(0);
  expect(s.first().status).toBe("unavailable");
});

test("the connection is not closed for being idle while a screen is there, and is afterwards", async () => {
  globalThis.setTimeout = ((callback: () => void, ms?: number, ...args: []) =>
    realSetTimeout(callback, ms === 120_000 ? 150 : ms, ...args)) as typeof setTimeout;
  const music = await house();
  const s = await settled();
  await pause(600);
  expect(music.open).toBe(1);
  expect(music.connections).toBe(1);
  s.leave();
  await expect.poll(() => music.open).toBe(0);
  await pause(700);
  expect(music.connections).toBe(1);
});

test("without players of Music Assistant there is no connection, and the first one makes it", async () => {
  const music = await server();
  music.add("kitchen");
  connectTo(music);
  const s = await screen();
  await pause(300);
  expect(music.connections).toBe(0);
  players.push(row("kitchen"));
  notify(JSON.stringify({ table: "media_players", op: "INSERT", family_id: STUB_FAMILY, new: { id: "x" }, old: null }));
  await expect.poll(() => s.live()).toEqual([true]);
  // A new name is told like any other change.
  players[0].nickname = "Herd";
  notify(JSON.stringify({ table: "media_players", op: "UPDATE", family_id: STUB_FAMILY, new: { id: "x" }, old: null }));
  await expect.poll(() => s.first()?.name).toBe("Herd");
});
