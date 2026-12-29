import { z } from "zod";
import type { Capability, MediaPlayerState } from "../types";

export const maConfig = z.strictObject({
  server_id: z.string().min(1).max(255),
  player_id: z.string().min(1).max(255),
  room_id: z.uuid().optional(),
  mcp: z.boolean().optional(),
});
const names = z.array(z.string()).default([]);
const optional = z.string().nullish();
export const maPlayer = z.object({
  player_id: z.string(),
  name: z.string(),
  available: z.boolean(),
  enabled: z.boolean().default(true),
  playback_state: optional,
  state: optional,
  powered: z.boolean().nullish(),
  supported_features: names,
  can_group_with: names,
  group_members: names,
  static_group_members: names,
  synced_to: optional,
  active_group: optional,
  active_source: optional,
  volume_level: z.number().nullish(),
  volume_muted: z.boolean().nullish(),
  volume_control: optional,
  mute_control: optional,
  power_control: optional,
  elapsed_time: z.number().nullish(),
  elapsed_time_last_updated: z.number().min(0).max(8640000000000).nullish(),
  current_media: z
    .object({
      title: optional,
      artist: optional,
      album: optional,
      image_url: optional,
      duration: z.number().nullish(),
    })
    .nullish(),
  source_list: z
    .array(
      z.object({
        id: z.string(),
        can_play_pause: z.boolean().optional(),
        can_seek: z.boolean().optional(),
        can_next_previous: z.boolean().optional(),
      }),
    )
    .default([]),
});
export type Speaker = z.infer<typeof maPlayer>;
export function stateFromMa(
  p: Speaker,
  targets: MediaPlayerState["targets"] = [],
  artworkUrl?: string,
  queueAvailable = true,
): MediaPlayerState {
  if (!p.enabled || !p.available) return { status: "unavailable", capabilities: [] };
  const media = p.current_media;
  const playback = p.playback_state ?? p.state;
  const status =
    p.powered === false ? "off" : playback === "playing" || playback === "paused" ? playback : "idle";
  const has = (feature: string) => p.supported_features.includes(feature);
  const controlled = (control?: string | null) => !!control && control !== "none";
  const caps: Capability[] = [];
  const source = p.source_list.find((s) => s.id === p.active_source);
  const own = !p.active_source || p.active_source === p.player_id;
  if (has("power") || controlled(p.power_control)) caps.push("power");
  if (has("volume_set") || controlled(p.volume_control)) caps.push("volume");
  if (has("volume_mute") || controlled(p.mute_control)) caps.push("mute");
  if (p.synced_to || p.active_group) caps.push("ungroup");
  else {
    if (queueAvailable) caps.push("browse", "favorites", "search", "queue");
    if (targets.some((t) => t.group)) caps.push("group");
    if (queueAvailable && own && targets.some((t) => t.transfer)) caps.push("transfer");
    if (status !== "off") {
      if ((own && queueAvailable) || source?.can_play_pause || has("pause")) caps.push("transport");
      if (status !== "idle") caps.push("stop");
      if ((own && queueAvailable && media) || source?.can_next_previous || has("next_previous"))
        caps.push("next", "previous");
      if (media?.duration && (source?.can_seek || has("seek"))) caps.push("seek");
    }
  }
  return {
    status,
    capabilities: caps,
    targets,
    title: media?.title ?? undefined,
    artist: media?.artist ?? undefined,
    album: media?.album ?? undefined,
    artworkUrl,
    volume: p.volume_level == null ? undefined : p.volume_level / 100,
    muted: p.volume_muted ?? undefined,
    duration: media?.duration || undefined,
    position: p.elapsed_time ?? undefined,
    positionUpdatedAt: p.elapsed_time_last_updated
      ? new Date(p.elapsed_time_last_updated * 1000).toISOString()
      : undefined,
  };
}
