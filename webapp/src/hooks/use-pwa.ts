"use client";

import { useState, useEffect, useCallback } from "react";
import { reloadOntoWaitingWorker } from "@/lib/stale-bundle";
import { isOtherBuild, updateReady } from "@/lib/build-id";
import { useBrowserValue } from "@/hooks/use-browser-value";
import { useRealtimeStatusStore } from "@/stores/realtime-status-store";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let unavailableNoted = false;

/**
 * Say once per page load that the app runs without a service worker, and why.
 * Info, not an error: nothing is broken, the page just isn't installable or
 * cached offline. Once, because the hook mounts again on client navigations.
 */
function noteServiceWorkerUnavailable(reason: unknown): void {
  if (unavailableNoted) return;
  unavailableNoted = true;
  const why = reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason);
  console.info(`[PWA] Running without a service worker (${why})`);
}

/**
 * Hook for PWA service worker registration
 */
export function useServiceWorker() {
  const [isRegistered, setIsRegistered] = useState(false);
  const [worker, setWorker] = useState({ waiting: false, installing: false });
  // The server runs another build than this page (told over the live-update
  // stream), and whether the browser has looked for its worker since.
  const otherBuild = useRealtimeStatusStore((s) => isOtherBuild(s.serverBuild));
  const [checked, setChecked] = useState(false);
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const container = "serviceWorker" in navigator ? navigator.serviceWorker : undefined;
    if (!container || typeof container.register !== "function") {
      noteServiceWorkerUnavailable("not supported by this browser");
      return;
    }

    let disposed = false;
    let stopWatching: (() => void) | undefined;

    const registerSW = async () => {
      // No service worker is a normal way for this app to run: plain http on
      // a LAN address, a self-signed certificate, a privacy mode, a test
      // browser that blocks workers. register() then rejects, or (Playwright's
      // block) resolves to nothing. Either way the app works without one, so
      // it is noted once, not logged as an error on every page.
      let reg: ServiceWorkerRegistration | undefined;
      try {
        reg = await container.register("/sw.js", { scope: "/" });
      } catch (error) {
        noteServiceWorkerUnavailable(error);
        return;
      }
      if (disposed) return;
      if (!reg) {
        noteServiceWorkerUnavailable("register() returned no registration");
        return;
      }

      // From here a registration exists, so anything that goes wrong is a
      // real fault and stays an error.
      try {
        setRegistration(reg);
        setIsRegistered(true);
        console.log("[PWA] Service worker registered");

        const watched = reg;
        let installing: ServiceWorker | null = null;
        const checkWaiting = () => {
          // A first install can claim the page before its "installed" event
          // reaches WebKit. Only a distinct waiting worker is an update.
          const waiting = watched.waiting;
          setWorker({
            waiting: Boolean(waiting && container.controller && waiting !== container.controller),
            installing: Boolean(watched.installing),
          });
        };
        const watchInstall = () => {
          installing?.removeEventListener("statechange", checkWaiting);
          installing = watched.installing;
          installing?.addEventListener("statechange", checkWaiting);
          // Covers both a previous visit's waiting update and a registration
          // whose updatefound event fired before register() resolved.
          checkWaiting();
        };
        watched.addEventListener("updatefound", watchInstall);
        container.addEventListener("controllerchange", checkWaiting);
        watchInstall();
        stopWatching = () => {
          installing?.removeEventListener("statechange", checkWaiting);
          watched.removeEventListener("updatefound", watchInstall);
          container.removeEventListener("controllerchange", checkWaiting);
        };
      } catch (error) {
        console.error("[PWA] Service worker setup failed:", error);
      }
    };

    void registerSW();
    return () => {
      disposed = true;
      stopWatching?.();
    };
  }, []);

  // Browsers look for a new sw.js on a page load, and a wall screen that
  // stays on Home never loads one: look now. Without a worker (plain http)
  // there is nothing to look for, and the page is simply out of date.
  useEffect(() => {
    if (!otherBuild) return;
    let alive = true;
    void (async () => {
      const container = "serviceWorker" in navigator ? navigator.serviceWorker : undefined;
      try {
        const reg = await container?.getRegistration();
        await reg?.update();
        const installing = Boolean(reg?.installing);
        if (alive) setWorker((w) => ({ ...w, installing }));
      } catch {
        // No worker to be had: the reload alone gets the new build.
      }
      if (alive) setChecked(true);
    })();
    return () => {
      alive = false;
      setChecked(false);
    };
  }, [otherBuild]);

  const isUpdateAvailable = updateReady({ ...worker, otherBuild, checked });

  const updateServiceWorker = useCallback(() => {
    const waiting = registration?.waiting;
    if (!waiting) {
      // Nothing is waiting — either there is no update, or the page has
      // been open long enough that the worker already took over. Reload
      // anyway rather than leaving the button inert, which is what it
      // used to be: install() called skipWaiting(), so `waiting` was
      // always null and this whole function was a no-op.
      window.location.reload();
      return;
    }

    // Reload once the new worker is actually in control, with a fallback if
    // activation never completes (shared with the stale-bundle recovery).
    reloadOntoWaitingWorker(waiting);
  }, [registration]);

  return { isRegistered, isUpdateAvailable, updateServiceWorker };
}

function readStandalone(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/**
 * Hook for PWA install prompt
 */
export function useInstallPrompt() {
  const [isInstallable, setIsInstallable] = useState(false);
  // Already running as the installed app, or installed from here since.
  const isStandalone = useBrowserValue(readStandalone, false);
  const [installedHere, setIsInstalled] = useState(false);
  const isInstalled = isStandalone || installedHere;
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    if (isStandalone) return;

    // Listen for install prompt
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
      setIsInstallable(true);
      console.log("[PWA] Install prompt available");
    };

    // Listen for successful install
    const handleAppInstalled = () => {
      setIsInstalled(true);
      setIsInstallable(false);
      setDeferredPrompt(null);
      console.log("[PWA] App installed");
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, [isStandalone]);

  const promptInstall = useCallback(async () => {
    if (!deferredPrompt) return false;

    try {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;

      if (outcome === "accepted") {
        setIsInstalled(true);
        setIsInstallable(false);
      }

      setDeferredPrompt(null);
      return outcome === "accepted";
    } catch (error) {
      console.error("[PWA] Install prompt error:", error);
      return false;
    }
  }, [deferredPrompt]);

  return { isInstallable, isInstalled, promptInstall };
}

/**
 * Combined PWA hook
 */
export function usePWA() {
  const sw = useServiceWorker();
  const install = useInstallPrompt();

  return {
    ...sw,
    ...install,
  };
}
