"use client";

import { useTranslations } from "next-intl";

// A host-networked container can legitimately use loopback. Explain the
// common bridge-network case without rejecting a working configuration.
function pointsToThisHost(value: string) {
  try {
    const host = new URL(value).hostname.replace(/\.+$/, "");
    return (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      /^127\.\d+\.\d+\.\d+$/.test(host) ||
      host === "[::1]" ||
      host === "0.0.0.0" ||
      host === "[::]"
    );
  } catch {
    return false;
  }
}

export function HomeAssistantUrlHint({ url }: { url: string }) {
  const t = useTranslations("settings.homeassistant");
  const isLocal = pointsToThisHost(url);
  return (
    <p
      id="ha-url-hint"
      role="status"
      className={isLocal ? "text-sm [overflow-wrap:anywhere]" : "text-xs text-muted-foreground"}
    >
      {isLocal ? t("urlLocalHint") : t("urlHint")}
    </p>
  );
}
