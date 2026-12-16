"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Gamepad2 } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { GameArt, GAME_ART_BG } from "@/plugins/games/game-art";
import { GAMES } from "@/plugins/games/catalog";
import { useHiddenGames, useUpdateHiddenGames } from "@/plugins/games/use-hidden-games";
import { withGameShown } from "@/plugins/games/visibility";
import { SETTINGS_KEYS } from "@/lib/settings-keys";

/**
 * Settings → Games: the shelf list, and which games are on it (#282).
 * The choice is the family's — a parent's, like the rest of Settings,
 * and behind the settings PIN on the server too — so every screen shows
 * the same shelf. A game switched off leaves the shelf; its row here
 * stays, without the link, so it can be switched back on.
 */
export default function GamesSettingsPage() {
  const t = useTranslations("settings.games");
  const tg = useTranslations("games");
  const { hidden, ready } = useHiddenGames();
  const update = useUpdateHiddenGames();

  return (
    <main id="main-content" className="min-h-page p-4 md:p-8 md:pt-20 relative safe-area-inset">
      <div className="relative z-10 max-w-2xl mx-auto space-y-6">
        <PageHeader title={t("title")} icon={Gamepad2} />

        <p className="text-sm text-muted-foreground">{t("intro")}</p>

        <Card id="library" data-setting="library" className="gap-0 p-2 sm:p-3">
          <h3 className="px-2 pt-2 font-medium">{t("libraryHeading")}</h3>
          <p className="px-2 pb-2 text-sm text-muted-foreground">{t("libraryHint")}</p>
          {GAMES.map((game) => {
            const shown = !hidden.includes(game.id);
            const name = tg(`${game.id}.name`);
            const body = (
              <>
                <span
                  aria-hidden="true"
                  className={`flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-xl sm:size-16 [&>svg]:size-[88%] ${shown ? "" : "opacity-40 grayscale"}`}
                  style={{ backgroundColor: GAME_ART_BG[game.id] }}
                >
                  <GameArt id={game.id} />
                </span>
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className={`block font-medium ${shown ? "" : "text-muted-foreground"}`}>{name}</span>
                  <span className="mt-0.5 block text-sm text-muted-foreground">
                    {shown ? tg(`${game.id}.tagline`) : t("hiddenGame")}
                  </span>
                </span>
              </>
            );
            return (
              <div key={game.id} className="flex items-center gap-2 rounded-xl pr-2" data-game={game.id}>
                {shown ? (
                  <Link
                    href={game.href}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-3 transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    {body}
                  </Link>
                ) : (
                  <div className="flex min-w-0 flex-1 items-center gap-3 px-2 py-3">{body}</div>
                )}
                <Switch
                  checked={shown}
                  disabled={!ready || update.isPending}
                  aria-label={t("showGame", { name })}
                  onCheckedChange={(next) =>
                    update.mutate(
                      { key: SETTINGS_KEYS.hiddenGames, value: withGameShown(hidden, game.id, next) },
                      { onError: (e) => { if (e.message !== "pin_required") toast.error(t("saveFailed")); } },
                    )
                  }
                />
              </div>
            );
          })}
          <p className="px-2 pt-2 pb-1 text-xs text-muted-foreground">{t("allOffHint")}</p>
        </Card>
      </div>
    </main>
  );
}
