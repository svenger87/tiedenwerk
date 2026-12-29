import { test, expect } from "@playwright/test";
import { WebSocketServer } from "ws";
import { once } from "node:events";
import { MusicSocket } from "../src/plugins/media/server/socket";
import {
  availableQueues,
  artworkTarget,
  allowedPlayers,
  nativeStates,
  runNative,
  speakers,
  Denied,
  credentials,
} from "../src/plugins/media/server/native";
import { haControl } from "../src/plugins/media/server/service";
import { stateFromHaEntity } from "../src/plugins/media/drivers/home-assistant";
import { action } from "../src/plugins/media/server/protocol";
import { maConfig } from "../src/plugins/media/drivers/music-assistant";
import type { MediaPlayer } from "../src/types/database";

function row(player_id: string, mcp = true): MediaPlayer {
  return {
    family_id: "family",
    id: "row-" + player_id,
    nickname: player_id,
    driver: "music_assistant",
    config: { player_id, mcp, server_id: "test" },
    position: 0,
    created_at: "",
    updated_at: "",
  };
}
const left = {
  player_id: "left",
  name: "Left",
  available: true,
  playback_state: "playing",
  volume_level: 37,
  supported_features: ["volume_set", "seek", "pause"],
  current_media: {
    title: "Title",
    artist: "Artist",
    duration: 90,
    image_url: "/imageproxy/private?token=hidden",
  },
  elapsed_time: 12,
  elapsed_time_last_updated: 1700000000,
  can_group_with: ["right"],
};
const right = { player_id: "right", available: true, name: "Right" };
const rows = [row("left"), row("right")];
const queues = availableQueues([
  { queue_id: "left", active: true, available: true, items: 3 },
  { queue_id: "right", active: false, available: true, items: 0 },
]);
const devices = nativeStates(allowedPlayers(rows, speakers([left, right]), true), queues);

test("same player contract for MA and HA, with dynamic controls and opaque artwork", () => {
  const ha = stateFromHaEntity({
    entity_id: "media_player.left",
    domain: "media_player",
    name: "Left",
    state: "playing",
    last_changed: "",
    attributes: { media_title: "Title", volume_level: 0.37, supported_features: 5 },
  });
  for (const state of [ha, devices[0].state]) {
    expect(state).toMatchObject({ status: "playing", title: "Title", volume: 0.37 });
    expect(state.capabilities).toEqual(expect.arrayContaining(["volume", "transport"]));
    expect(state.capabilities).not.toContain("mute");
  }
  expect(devices[0].state).toMatchObject({
    position: 12,
    duration: 90,
    positionUpdatedAt: "2023-11-14T22:13:20.000Z",
  });
  expect(JSON.stringify(devices[0].state)).not.toContain("hidden");
  expect(devices[1].state.capabilities).not.toContain("volume");
  expect(haControl({ kind: "setVolume", volume: 0.37 })).toMatchObject({
    service: "volume_set",
    data: { volume_level: 0.37 },
  });
  expect(() => haControl({ kind: "group", target: "row-right" })).toThrow(Denied);
});
test("MCP denies unshared, indirect, unknown and reverse-linked group members", () => {
  const all = speakers([
    { ...left, group_members: ["right"] },
    { ...right, static_group_members: ["third"] },
    { ...right, player_id: "third" },
  ]);
  expect(allowedPlayers([...rows, row("third", false)], all, true)).toHaveLength(0);
  expect(allowedPlayers([...rows, row("third", false)], all, false)).toHaveLength(3);
  expect(allowedPlayers(rows, all, true)).toHaveLength(0);
  expect(
    allowedPlayers([row("right")], speakers([{ ...left, group_members: ["right"] }, right]), true),
  ).toHaveLength(0);
});
test("configuration and operation schemas reject secret fields and arbitrary proxy calls", () => {
  expect(maConfig.safeParse({ player_id: "a", token: "private" }).success).toBe(false);
  for (const url of ["ftp://host", "http://name:pw@host", "http://host/?next=x", "http://host/path"])
    expect(credentials.safeParse({ url, token: "x" }).success).toBe(false);
  for (const payload of [
    { kind: "players/all" },
    { kind: "play", player_id: "other" },
    { kind: "setVolume", volume: 1.1 },
    { kind: "move", item: "x", shift: 10000 },
  ])
    expect(action.safeParse(payload).success).toBe(false);
});
test("MA WebSocket authenticates, resyncs on events and reconnects without replay", async () => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/ws" });
  await once(server, "listening");
  const address = server.address();
  if (typeof address === "string" || !address) throw new Error();
  const socket = new MusicSocket({ url: "http://127.0.0.1:" + address.port, token: "private" });
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  let revision = 0;
  server.on("connection", (ws) => {
    ws.send(JSON.stringify({ server_id: "test", schema_version: 101 }));
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      calls.push(msg);
      const { message_id, command, args } = msg;
      if (command === "players/cmd/stop") {
        ws.terminate();
        return;
      }
      const result =
        command === "auth"
          ? args.token === "private"
          : command === "players/all"
            ? [{ ...left, volume_level: revision }, right]
            : command === "player_queues/all"
              ? [...queues.values()]
              : command === "music/search"
                ? {
                    tracks: [
                      {
                        uri: "library://track/123",
                        name: "Song",
                        media_type: "track",
                        metadata: { images: [{ proxy_id: "cover1" }] },
                      },
                      { uri: "http://bad", name: "bad", media_type: "track" },
                    ],
                  }
                : command === "player_queues/items"
                  ? [{ queue_item_id: "abc", name: "Song", streamdetails: { token: "private" } }]
                  : null;
      ws.send(JSON.stringify({ message_id, result }));
    });
  });
  try {
    const get = async () => speakers(await socket.players())[0].volume_level;
    expect(await get()).toBe(0);
    expect(availableQueues(await socket.queues()).size).toBe(2);
    expect(calls[0].command).toBe("auth");
    const noQueue = nativeStates(allowedPlayers(rows, speakers([left, right]), true), new Map());
    expect(noQueue[0].state.capabilities).not.toContain("queue");
    expect(noQueue[0].state.capabilities).not.toContain("transfer");
    revision++;
    for (const client of server.clients)
      client.send(JSON.stringify({ event: "player_updated", object_id: "left" }));
    await expect.poll(get).toBe(1);
    const run = (op: Parameters<typeof runNative>[4], family = "family") =>
      runNative(socket, family, devices, "row-left", op);
    const search = await run({ kind: "browse", query: "Song" });
    if (!("nodes" in search) || !search.nodes) throw new Error();
    expect(search.nodes).toHaveLength(1);
    const thumb = search.nodes[0].artworkUrl!;
    expect(artworkTarget(socket, "family", "row-left", devices[0].p, thumb).pathname).toBe(
      "/imageproxy/cover1",
    );
    expect(() => artworkTarget(socket, "family", "row-right", devices[0].p, thumb)).toThrow(Denied);
    expect(() => artworkTarget(socket, "family", "row-left", devices[0].p, "/imageproxy/other")).toThrow(
      Denied,
    );
    const item = search.nodes[0].id;
    await expect(run({ kind: "add", item }, "other")).rejects.toThrow(Denied);
    await expect(run({ kind: "add", item: "http://internal/" })).rejects.toThrow(Denied);
    await run({ kind: "add", item });
    expect(calls.at(-1)).toMatchObject({
      command: "player_queues/play_media",
      args: { queue_id: "left", media: "library://track/123", option: "add" },
    });
    expect(await run({ kind: "queue" })).toEqual({ items: [{ queue_item_id: "abc", name: "Song" }] });
    await run({ kind: "move", item: "abc", shift: -1 });
    expect(calls.at(-1)?.args).toEqual({ queue_id: "left", queue_item_id: "abc", pos_shift: -1 });
    await run({ kind: "group", target: "row-right" });
    expect(calls.at(-1)?.args).toEqual({ player_id: "right", target_player: "left" });
    await run({ kind: "transfer", target: "row-right" });
    expect(calls.at(-1)?.args).toMatchObject({ source_queue_id: "left", target_queue_id: "right" });
    const before = calls.length;
    for (const kind of ["group", "transfer"] as const) {
      await expect(run({ kind, target: "foreign" })).rejects.toThrow(Denied);
      const restricted = nativeStates(
        allowedPlayers([row("left"), row("right", false)], speakers([left, right]), true),
        queues,
      );
      await expect(
        runNative(socket, "family", restricted, "row-left", { kind, target: "row-right" }),
      ).rejects.toThrow(Denied);
    }
    expect(calls).toHaveLength(before);
    revision++;
    await expect(run({ kind: "stop" })).rejects.toThrow("unavailable");
    await expect.poll(() => calls.filter((c) => c.command === "auth").length).toBe(2);
    expect(await get()).toBe(2);
    expect(calls.filter((c) => c.command === "players/cmd/stop")).toHaveLength(1);
  } finally {
    socket.close();
    server.close();
  }
});
