"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useCallService, useHomeAssistantEntityStates } from "./use-home-assistant";
import { haCommand, stateFromHaEntity } from "@/plugins/media/drivers/home-assistant";
import type { MediaCommand, MediaPlayerState } from "@/plugins/media/types";
import type { MediaPlayer } from "@/types/database";

/** RFC-003 §2.3. */
const ALL_POLL_MS = 10_000;
const ACTIVE_POLL_MS = 3_000;

/** The HA entity a row points at. `config` is `Json`, so the cast happens here. */
export function entityIdOf(player: MediaPlayer): string {
  if (player.driver !== "home_assistant") return "";
  return String((player.config as { entity_id?: string })?.entity_id ?? "");
}

/**
 * Read every configured player, and read the one on screen more often.
 *
 * Two rates rather than one: something has to notice that a device started
 * playing, which is a slow question, while the device already on screen needs
 * volume and track changes to feel immediate. Position is not a reason to poll
 * at all — it is interpolated. RFC-003 §2.3.
 */
export function useMediaPlayerStates(
  players: MediaPlayer[],
  activeId?: string,
): Record<string, MediaPlayerState> {
  const native = players.find((p) => p.driver === "music_assistant");
  const states = useQuery({
    queryKey: ["media-states", native?.family_id],
    enabled: Boolean(native),
    queryFn: async () => {
      const response = await fetch("/api/media-players/states");
      if (!response.ok) throw new Error("unavailable");
      const { players } = (await response.json()) as { players: (MediaPlayerState & { id: string })[] };
      return Object.fromEntries(players.map((p) => [p.id, p]));
    },
    retry: false,
    refetchInterval: (q) =>
      q.state.error || (q.state.data && Object.values(q.state.data).every((p) => p.status === "unavailable"))
        ? 60_000
        : activeId && native
          ? ACTIVE_POLL_MS
          : ALL_POLL_MS,
  });
  const allIds = useMemo(() => players.map(entityIdOf).filter(Boolean), [players]);
  const activeEntity = useMemo(() => {
    const p = players.find((x) => x.id === activeId);
    return p ? [entityIdOf(p)].filter(Boolean) : [];
  }, [players, activeId]);

  // Noticing that something started is a slow question; the device already on
  // screen needs to feel immediate. Position is not a reason to poll at all.
  const all = useHomeAssistantEntityStates(allIds, undefined, ALL_POLL_MS);
  const active = useHomeAssistantEntityStates(activeEntity, undefined, ACTIVE_POLL_MS);

  return useMemo(() => {
    const byEntity = new Map((all.data ?? []).map((e) => [e.entity_id, e]));
    // The active device's fresher read wins where both exist.
    for (const e of active.data ?? []) byEntity.set(e.entity_id, e);

    const out: Record<string, MediaPlayerState> = {};
    for (const p of players) {
      out[p.id] =
        p.driver === "music_assistant"
          ? (!states.isError && states.data?.[p.id]) || { status: "unavailable", capabilities: [] }
          : stateFromHaEntity(byEntity.get(entityIdOf(p)));
    }
    return out;
  }, [players, all.data, active.data, states.data, states.isError]);
}

/**
 * Issue a command.
 *
 * Errors are returned to the caller rather than surfaced here: the card shows a
 * quiet inline mark and rolls its optimistic state back. A modal on a wall
 * display nobody is standing at is worse than the failed tap. RFC-003 §8.
 */
export async function playerRequest(id: string, operation: unknown) {
  const response = await fetch(`/api/media-players/${id}/command`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(operation),
  });
  if (!response.ok) throw new Error("media command failed");
  return response.json();
}

export function useMediaCommand() {
  const qc = useQueryClient();
  const native = useMutation({
    mutationFn: ({ id, command }: { id: string; command: MediaCommand }) => playerRequest(id, command),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["media-states"] }),
  });
  const { mutateAsync, isPending } = useCallService();

  const run = async (player: MediaPlayer, command: MediaCommand) => {
    if (player.driver === "music_assistant")
      return void (await native.mutateAsync({ id: player.id, command }));
    const entity_id = entityIdOf(player);
    if (!entity_id) throw new Error("player has no entity_id");

    const call = haCommand(command);
    if (!call) throw new Error("unsupported command");
    await mutateAsync({ domain: "media_player", service: call.service, entity_id, service_data: call.data });
  };

  return { run, isPending: isPending || native.isPending };
}
