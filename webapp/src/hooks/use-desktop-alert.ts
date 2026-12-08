"use client";

import { useEffect, useMemo, useState } from "react";
import { desktopBridge } from "@/lib/desktop-bridge";
import { desktopAlertSender, supportsDesktopAlert } from "@/lib/desktop-alert";

type Send = (active: boolean) => Promise<void>;

/**
 * Holds a wall screen's display on while `active` (a live safety alarm or its
 * all clear), through the desktop app's `alert` (lib/desktop-alert.ts). In a
 * browser, or in an app without the "alert" capability, it does nothing.
 */
export function useDesktopAlert(active: boolean) {
  const [send, setSend] = useState<Send | null>(null);

  useEffect(() => {
    const bridge = desktopBridge();
    if (!bridge || typeof bridge.alert !== "function") return;
    let cancelled = false;
    bridge
      .hello()
      .then((hello) => {
        if (!cancelled && supportsDesktopAlert(hello)) setSend(() => (on: boolean) => bridge.alert!(on));
      })
      .catch(() => {
        // An app that cannot answer is not asked; its own rules hold.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const sender = useMemo(() => (send ? desktopAlertSender(send) : null), [send]);
  // Gone (or the app's answer changed): let go of the display.
  useEffect(() => () => sender?.dispose(), [sender]);

  useEffect(() => {
    sender?.set(active);
  }, [sender, active]);
}
