"use client";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useSaveMediaPlayer } from "@/hooks/use-media-players";
import { useRooms } from "@/hooks/use-rooms-table";
import { useFamilyStore } from "@/stores/family-store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import type { MediaPlayer } from "@/types/database";

const path = "/api/media-players/music-assistant";
type Speaker = { server_id: string; id: string; name: string };
type Config = { player_id: string; room_id?: string; mcp?: boolean };

export function PlayerAccess({ player }: { player: MediaPlayer }) {
  const t = useTranslations("media");
  const save = useSaveMediaPlayer();
  const rooms = useRooms();
  const config = player.config as Config;
  function change(update: Partial<Config>) {
    save.mutate(
      { id: player.id, config: { ...config, ...update } },
      { onError: () => toast.error(t("commandFailed")) },
    );
  }
  return (
    <div className="flex flex-wrap gap-3 items-center">
      <select
        aria-label={t("room")}
        className="max-w-48 min-h-11 rounded-xl border bg-background px-2"
        value={config.room_id ?? ""}
        disabled={save.isPending}
        onChange={(e) => change({ room_id: e.target.value || undefined })}
      >
        <option value="">{t("room")}</option>
        {rooms.data.map((room) => (
          <option key={room.id} value={room.id}>
            {room.name}
          </option>
        ))}
      </select>
      <label className="flex items-center gap-2 min-h-11 text-sm">
        <input
          type="checkbox"
          checked={!!config.mcp}
          disabled={save.isPending}
          onChange={(e) => change({ mcp: e.target.checked })}
        />
        {t("shareMcp")}
      </label>
    </div>
  );
}

export function MusicSettings({ players }: { players: MediaPlayer[] }) {
  const family = useFamilyStore((s) => s.family);
  const t = useTranslations("media");
  const save = useSaveMediaPlayer();
  const qc = useQueryClient();
  const settings = useQuery({
    queryKey: ["music-settings", family?.id],
    enabled: !!family,
    queryFn: async () => {
      const response = await fetch(path);
      if (!response.ok) throw new Error();
      return (await response.json()).url as string;
    },
  });
  const [url, setUrl] = useState<string>();
  const [token, setToken] = useState("");
  const [found, setFound] = useState<Speaker[]>([]);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState("");
  const address = url ?? settings.data ?? "";
  const selected = players
    .filter((p) => p.driver === "music_assistant")
    .map((p) => (p.config as Config).player_id);
  const available = found.filter((p) => !selected.includes(p.id));
  const speaker = available.find((s) => s.id === picked);
  async function connect(mode: "test" | "save" | "delete") {
    setBusy(true);
    setFound([]);
    setPicked("");
    try {
      const response = await fetch(
        path,
        mode === "delete"
          ? { method: "DELETE" }
          : {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ url: address, token: token || undefined, save: mode === "save" }),
            },
      );
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (mode !== "test") {
        setUrl(result.url ?? "");
        setToken("");
        setFound(result.players ?? []);
        await settings.refetch();
        await qc.invalidateQueries({ queryKey: ["media-states"] });
      }
      toast.success(t(mode === "test" ? "connected" : "saved"));
    } catch {
      toast.error(t("commandFailed"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="grid gap-3 p-4">
      <h2 className="font-semibold">Music Assistant</h2>
      <label>
        {t("server")}
        <Input
          type="url"
          disabled={busy}
          value={address}
          placeholder="http://music-assistant.local:8095"
          onChange={(e) => {
            setUrl(e.target.value);
            setFound([]);
            setToken("");
          }}
        />
      </label>
      <label>
        {t("token")}
        <Input
          type="password"
          autoComplete="new-password"
          value={token}
          disabled={busy}
          placeholder={settings.data && settings.data === address ? "••••••••" : ""}
          onChange={(e) => {
            setToken(e.target.value);
            setFound([]);
          }}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={!address || busy} onClick={() => connect("test")}>
          {t("checkConnection")}
        </Button>
        <Button disabled={!address || busy} onClick={() => connect("save")}>
          {t("discover")}
        </Button>
        {settings.data && (
          <Button variant="ghost" disabled={busy} onClick={() => connect("delete")}>
            {t("disconnect")}
          </Button>
        )}
      </div>
      {found.length > 0 && (
        <div className="flex flex-wrap gap-3">
          <select
            className="min-w-0 flex-1 min-h-11 rounded-xl border bg-background px-2"
            aria-label={t("pickEntity")}
            value={picked}
            onChange={(e) => setPicked(e.target.value)}
          >
            <option value="">{t("pickEntity")}</option>
            {available.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <Button
            disabled={!speaker || save.isPending}
            onClick={() =>
              speaker &&
              save.mutate(
                {
                  driver: "music_assistant",
                  nickname: speaker.name,
                  position: players.length,
                  config: { player_id: speaker.id, server_id: speaker.server_id },
                },
                { onSuccess: () => setPicked(""), onError: () => toast.error(t("commandFailed")) },
              )
            }
          >
            {t("addPlayer")}
          </Button>
        </div>
      )}
    </Card>
  );
}
