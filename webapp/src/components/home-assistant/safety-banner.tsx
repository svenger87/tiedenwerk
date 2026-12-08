"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { ChevronRight, WifiOff } from "lucide-react";
import { useSafetyAlerts, useSafetyEntity, type SafetyAlert } from "@/hooks/use-safety-alerts";
import { useHaStates } from "@/hooks/use-ha-states";
import { useEntityAction } from "@/hooks/use-entity-action";
import { EntityDetailSheet } from "@/components/home-assistant/entity-detail-sheet";
import { iconFor } from "@/lib/ha/domains";
import type { HAEntity } from "@/types/home-assistant";

/** The banner's height on the root, for a page that is exactly one screen tall (globals.css, designed-home.tsx). */
const HEIGHT_VAR = "--safety-banner-h";
const NO_STATES: ReadonlyMap<string, HAEntity> = new Map();

/**
 * The live safety banner: one line for every smoke, leak, gas and CO detector
 * Home Assistant reports as on (hooks/use-safety-alerts.ts), at the top of
 * every page (providers.tsx puts it above the page in PageShell). It wakes
 * the screen: the screensaver stays off while it has a line.
 *
 * It has no close button. It goes when every detector has cleared, and not
 * before: a smoke alarm that could be tapped away on a wall screen would be
 * tapped away by a child. When Home Assistant can no longer be asked, the
 * lines stay, marked as not confirmed, rather than vanish as if all were well.
 *
 * Tapping a line opens that detector's detail sheet (state, history,
 * attributes; nothing to drive on a binary sensor).
 */
export function SafetyBanner() {
  const t = useTranslations("homeAutomation.safety");
  const { alerts, stale } = useSafetyAlerts();
  const [openId, setOpenId] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const shown = alerts.length > 0;

  // The page under it is one banner shorter (a designed Home fits the screen exactly).
  useEffect(() => {
    const el = ref.current;
    const root = document.documentElement;
    if (!el) {
      root.style.removeProperty(HEIGHT_VAR);
      return;
    }
    const update = () => root.style.setProperty(HEIGHT_VAR, `${el.getBoundingClientRect().height}px`);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty(HEIGHT_VAR);
    };
  }, [shown]);

  const opened = alerts.find((a) => a.entityId === openId) ?? null;

  if (!shown) return null;

  return (
    <>
      <div
        ref={ref}
        role="alert"
        data-testid="safety-banner"
        // z-60: above a dialog or sheet and its dimming overlay (z-50), so an
        // alarm is not greyed out behind whatever was open; under the
        // assistant prompt (z-90) and the screensaver (z-100, never up with a
        // line here). It takes no clicks from an open modal: Radix makes the
        // page under a modal inert to the pointer, the banner included.
        className="sticky z-[60] border-b border-destructive bg-destructive text-destructive-foreground elev-md"
        style={{ top: "var(--safe-top, 0px)" }}
      >
        {/* Read out with the lines, not instead of them (a label on an alert can replace its text). */}
        <h2 className="sr-only">{t("label")}</h2>
        <ul className="flex flex-col divide-y divide-destructive-foreground/20 px-2 md:px-4 lg:px-6">
          {alerts.map((alert) => (
            <li key={alert.entityId}>
              <SafetyLine alert={alert} onOpen={() => setOpenId(alert.entityId)} />
            </li>
          ))}
        </ul>
        {stale && (
          <p className="flex items-center gap-2 border-t border-destructive-foreground/20 bg-black/15 px-4 py-1.5 text-sm font-medium md:px-6 lg:px-8">
            <WifiOff className="size-4 shrink-0" aria-hidden="true" />
            {t("stale")}
          </p>
        )}
      </div>
      {opened && <SafetySheet alert={opened} onClose={() => setOpenId(null)} />}
    </>
  );
}

function SafetyLine({ alert, onOpen }: { alert: SafetyAlert; onOpen: () => void }) {
  const t = useTranslations("homeAutomation.safety");
  const format = useFormatter();
  const now = useNow({ updateInterval: 30_000 });
  const Icon = useMemo(
    () => iconFor({ entity_id: alert.entityId, state: "on", attributes: { device_class: alert.deviceClass } }),
    [alert.entityId, alert.deviceClass],
  );

  const since = alert.since ? new Date(alert.since) : null;
  // A clock a little behind Home Assistant's must not say "in 5 seconds".
  const when = since && !Number.isNaN(since.getTime()) ? format.relativeTime(since < now ? since : now, now) : null;

  return (
    <button
      type="button"
      data-safety-line
      onClick={onOpen}
      className="flex min-h-12 w-full items-center gap-3 px-2 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-destructive-foreground/80 md:gap-4 md:px-2"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-destructive-foreground/15">
        {/* eslint-disable-next-line react-hooks/static-components -- iconFor() hands back one of a fixed set of module-level icons, never a new component */}
        <Icon className="size-5" strokeWidth={2} aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base font-semibold md:text-lg lg:text-xl">
          {/* deviceClass is one of SAFETY_ALERT_CLASSES, each with its word. */}
          {t(`kind.${alert.deviceClass}`)}
          <span aria-hidden="true"> — </span>
          <span className="font-medium">{alert.name}</span>
        </span>
        {(alert.room || when) && (
          <span className="block truncate text-sm text-destructive-foreground/85">
            {[alert.room, when].filter(Boolean).join(" · ")}
          </span>
        )}
      </span>
      <ChevronRight className="size-5 shrink-0 opacity-80" aria-hidden="true" />
    </button>
  );
}

/** The detector's detail sheet: read only, a binary sensor has nothing to drive. */
function SafetySheet({ alert, onClose }: { alert: SafetyAlert; onClose: () => void }) {
  const entity = useSafetyEntity(alert.entityId);
  const states = useHaStates(false);
  const action = useEntityAction(states.data?.byId ?? NO_STATES);
  if (!entity) return null;
  return (
    <>
      <EntityDetailSheet
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        entity={entity}
        displayName={alert.name}
        roomName={alert.room}
        action={action}
        readOnly
      />
      {action.dialog}
    </>
  );
}
