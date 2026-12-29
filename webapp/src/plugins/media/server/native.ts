import { createHmac, createHash } from "node:crypto";
import { z } from "zod";
import { maPlayer, maConfig, stateFromMa, type Speaker } from "../drivers/music-assistant";
import { getStoredSecrets } from "@/lib/integration-secrets";
import { SETTINGS_KEYS } from "@/lib/settings-keys";
import type { MediaPlayer } from "@/types/database";
import { connection, type MusicSocket } from "./socket";
import type { Operation } from "./protocol";
import type { Capability, BrowseNode } from "../types";

export const credentials = z.object({
  url: z.url().refine((value) => {
    const u = new URL(value);
    return (
      ["http:", "https:"].includes(u.protocol) &&
      !u.username &&
      !u.password &&
      u.pathname === "/" &&
      !u.search &&
      !u.hash
    );
  }),
  token: z.string().trim().min(1).max(4096),
});
export async function nativeSocket(family: string) {
  return connection(family, credentials.parse(await getStoredSecrets(family, SETTINGS_KEYS.musicAssistant)));
}
export function speakers(data: unknown) {
  return z
    .array(z.unknown())
    .parse(data)
    .flatMap((raw) => {
      const parsed = maPlayer.safeParse(raw);
      return parsed.success && parsed.data.enabled ? [parsed.data] : [];
    });
}
export class Denied extends Error {}
export function allowedPlayers(rows: MediaPlayer[], all: Speaker[], assistant: boolean) {
  const selected = new Map<string, MediaPlayer>();
  for (const row of rows) {
    const config = maConfig.safeParse(row.config);
    if (row.driver === "music_assistant" && config.success && (!assistant || config.data.mcp))
      selected.set(config.data.player_id, row);
  }
  // Check the whole connected component, including links reported only by
  // the parent, static groups, nested groups and a missing/offline member.
  const edges = new Map<string, Set<string>>();
  function link(a: string, b: string) {
    if (!edges.has(a)) edges.set(a, new Set());
    edges.get(a)!.add(b);
  }
  const live = new Map(all.map((p) => [p.player_id, p]));
  for (const p of all)
    for (const id of [...p.group_members, ...p.static_group_members, p.synced_to, p.active_group]) {
      if (id) {
        link(p.player_id, id);
        link(id, p.player_id);
      }
    }
  const blocked = new Set([...edges.keys()].filter((id) => !selected.has(id) || !live.has(id)));
  for (const id of blocked) for (const other of edges.get(id) ?? []) blocked.add(other);
  return all.flatMap((p) => {
    const row = selected.get(p.player_id);
    return row && !blocked.has(p.player_id) ? [{ p, row }] : [];
  });
}
export function picture(p: Speaker) {
  const raw = p.current_media?.image_url;
  if (!raw) return;
  return "/ma/" + createHash("sha256").update(raw).digest("hex");
}
const queueInfo = z.object({
  queue_id: z.string(),
  available: z.boolean(),
  items: z.number(),
  active: z.boolean(),
});
export function availableQueues(data: unknown) {
  const rows = Array.isArray(data)
    ? data.flatMap((raw) => {
        const parsed = queueInfo.safeParse(raw);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  return new Map(rows.filter((q) => q.available).map((q) => [q.queue_id, q]));
}
export function nativeStates(
  allowed: ReturnType<typeof allowedPlayers>,
  queues: ReturnType<typeof availableQueues>,
) {
  return allowed.map(({ p, row }) => {
    const queue = queues.get(p.player_id);
    const targets = allowed.flatMap(({ p: other, row: dest }) => {
      if (other === p || !other.available || other.synced_to || other.active_group) return [];
      const group =
        p.can_group_with.includes(other.player_id) &&
        !other.group_members.some((id) => id !== other.player_id) &&
        !other.static_group_members.length;
      return [
        {
          id: dest.id,
          name: dest.nickname,
          group,
          transfer:
            !!queue?.active &&
            queue.items > 0 &&
            queues.has(other.player_id) &&
            !p.group_members.includes(other.player_id),
        },
      ];
    });
    return { p, row, state: stateFromMa(p, targets, picture(p), !!queue) };
  });
}
// Only accept provider items actually returned to this household by MA.
// Never pass a user-supplied URL, filesystem path or command through.
const uri = z
  .string()
  .max(1200)
  .regex(
    /^(?!https?:|file:|url:)[\w.-]+:\/\/(track|album|artist|playlist|radio|podcast|audiobook)\/[^\s]+$/i,
  );
function handle(socket: MusicSocket, family: string, value: string) {
  const signature = createHmac("sha256", socket.config.token)
    .update(JSON.stringify([family, socket.config.url, socket.serverId, value]))
    .digest("base64url");
  return signature + "." + Buffer.from(value).toString("base64url");
}
const proxyId = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);
const images = z.object({ images: z.array(z.object({ proxy_id: proxyId.nullish() })) });
export function artworkTarget(
  socket: MusicSocket,
  family: string,
  rowId: string,
  speaker: Speaker,
  src: string,
) {
  const origin = socket.config.url;
  if (src.startsWith("/ma/thumb/")) {
    const key = src.slice("/ma/thumb/".length);
    const id = Buffer.from(key.slice(44), "base64url").toString();
    if (!proxyId.safeParse(id).success || handle(socket, family + ":" + rowId, id) !== key)
      throw new Denied();
    return new URL("/imageproxy/" + id + "?size=160", origin);
  }
  if (picture(speaker) !== src) throw new Denied();
  const url = new URL(speaker.current_media!.image_url!, origin);
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    !/^\/imageproxy(?:\/[a-zA-Z0-9_-]+)?$/.test(url.pathname)
  )
    throw new Denied();
  return url;
}
const libraryItem = z.object({
  metadata: z.unknown(),
  uri,
  name: z.string(),
  media_type: z.string(),
  artists: z.array(z.object({ name: z.string() })).optional(),
});
const queueItem = z.object({ queue_item_id: z.string(), name: z.string() });
export async function runNative(
  socket: MusicSocket,
  family: string,
  players: ReturnType<typeof nativeStates>,
  id: string,
  op: Operation,
) {
  const current = players.find((x) => x.row.id === id);
  if (!current) throw new Denied();
  const { p, state } = current;
  const player_id = p.player_id;
  const queue_id = player_id;
  const requireCap = (cap: Capability) => {
    if (!state.capabilities.includes(cap)) throw new Denied();
  };
  const command = async (name: string, args: object = {}) => {
    await socket.call("players/cmd/" + name, { player_id, ...args });
    return { ok: true };
  };
  const edit = async (name: string, args: object = {}) => {
    await socket.call("player_queues/" + name, { queue_id, ...args });
    return { ok: true };
  };
  switch (op.kind) {
    case "browse": {
      requireCap(op.query ? "search" : op.favorite ? "favorites" : "browse");
      const result = op.query
        ? Object.values(
            z
              .record(z.string(), z.unknown())
              .parse(await socket.call("music/search", { search_query: op.query, limit: 15 })),
          ).flat()
        : z.array(z.unknown()).parse(
            await socket.call("music/" + (op.category ?? "tracks") + "/library_items", {
              limit: 50,
              offset: op.offset ?? 0,
              ...(op.favorite ? { favorite: true } : {}),
            }),
          );
      const nodes: BrowseNode[] = result.flatMap((raw) => {
        const parsed = libraryItem.safeParse(raw);
        if (!parsed.success) return [];
        const it = parsed.data;
        const thumb = images.safeParse(it.metadata).data?.images.find((image) => image.proxy_id)?.proxy_id;
        return [
          {
            id: handle(socket, family, it.uri),
            type: it.media_type,
            artworkUrl: thumb ? "/ma/thumb/" + handle(socket, family + ":" + id, thumb) : undefined,
            title: [it.name, it.artists?.map((a) => a.name).join(", ")].filter(Boolean).join(" · "),
            playable: true,
            expandable: false,
          },
        ];
      });
      return { nodes, more: !op.query && result.length === 50 };
    }
    case "playMedia":
    case "add": {
      requireCap(op.kind === "add" ? "queue" : "browse");
      const key = op.kind === "add" ? op.item : op.contentId;
      const media = Buffer.from(key.slice(44), "base64url").toString();
      if (!uri.safeParse(media).success || handle(socket, family, media) !== key) throw new Denied();
      return edit("play_media", { media, option: op.kind === "add" ? "add" : "replace" });
    }
    case "queue":
      requireCap("queue");
      return {
        items: z
          .array(queueItem)
          .parse(await socket.call("player_queues/items", { queue_id, limit: 100, offset: 0 })),
      };
    case "move":
      requireCap("queue");
      return edit("move_item", { queue_item_id: op.item, pos_shift: op.shift });
    case "remove":
      requireCap("queue");
      return edit("delete_item", { item_id_or_index: op.item });
    case "clear":
      requireCap("queue");
      return edit("clear");
    case "group":
    case "transfer": {
      requireCap(op.kind);
      const target = players.find((x) => x.row.id === op.target);
      if (!target || !state.targets?.find((t) => t.id === op.target)?.[op.kind]) throw new Denied();
      if (op.kind === "group")
        return command("group", { player_id: target.p.player_id, target_player: player_id });
      await socket.call("player_queues/transfer", {
        source_queue_id: queue_id,
        target_queue_id: target.p.player_id,
        auto_play: true,
      });
      return { ok: true };
    }
    case "ungroup":
      requireCap("ungroup");
      return command("ungroup");
    case "power":
      requireCap("power");
      return command("power", { powered: op.on });
    case "setMuted":
      requireCap("mute");
      return command("volume_mute", { muted: op.muted });
    case "setVolume":
      requireCap("volume");
      return command("volume_set", { volume_level: Math.round(op.volume * 100) });
    case "seek":
      requireCap("seek");
      if (op.position > (state.duration ?? 0)) throw new Denied();
      return command("seek", { position: Math.floor(op.position) });
    case "play":
    case "pause":
    case "playPause":
      requireCap("transport");
      return command(op.kind === "playPause" ? "play_pause" : op.kind);
    default:
      requireCap(op.kind);
      return command(op.kind);
  }
}
