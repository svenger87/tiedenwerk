import { Music } from "lucide-react";
import type { SurfacePlugin } from "../types";
import { useMediaPlayersCount } from "@/hooks/use-media-players";

export const mediaPlugin: SurfacePlugin = {
  id: "media",
  navItem: { href: "/media", icon: Music, labelKey: "media" },
  settingsItem: {
    href: "/settings/media-players",
    icon: Music,
    titleKey: "settingsTitle",
    descriptionKey: "settingsDescription",
  },
  hasDashboardWidget: true,
  isNavVisible: (ctx) => {
    if (ctx.ownDataLoading) return "loading";
    return (ctx.ownDataCount ?? 0) > 0;
  },
  useOwnDataCount: useMediaPlayersCount,
  i18nNamespace: "media",
};
