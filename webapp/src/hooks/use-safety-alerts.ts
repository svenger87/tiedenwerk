"use client";

import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useSetting } from "@/hooks/use-queries";
import { useHaStates } from "@/hooks/use-ha-states";
import { useHomeAssistantStatus } from "@/hooks/use-home-assistant";
import { isHaConnected } from "@/lib/ha-connection";
import { useCatalogue } from "@/hooks/use-catalogue";
import { useRooms } from "@/hooks/use-rooms-table";
import { isSafetyAlert, safetyAlertsOn, type SafetyAlertClass } from "@/lib/ha/domains";
import { SETTINGS_KEYS } from "@/lib/settings-keys";
import {
  NO_TRACKER,
  dismissAllClear,
  observeSafety,
  shownAllClear,
  type AllClear,
  type SafetyObservation,
  type SafetyTracker,
} from "@/lib/ha/safety-all-clear";
import type { HAEntity } from "@/types/home-assistant";

/** A smoke, leak, gas or CO detector that is going off. */
export interface SafetyAlert {
  entityId: string;
  /** The catalogue's name for it if it has one, otherwise Home Assistant's. */
  name: string;
  /** One of SAFETY_ALERT_CLASSES (lib/ha/domains.ts): isSafetyAlert let only those through. */
  deviceClass: SafetyAlertClass;
  /** The catalogue's room, when the detector is filed under one. */
  room?: string;
  /** When it went on (Home Assistant's last_changed). */
  since?: string;
}

export interface SafetyAlerts {
  /** In the order they went on, the first first. */
  alerts: SafetyAlert[];
  /**
   * The alerts are the last ones known and may be over: Home Assistant
   * refused the token, or the last poll failed while some were on.
   */
  stale: boolean;
}

const NONE: SafetyAlerts = { alerts: [], stale: false };

const sinceOf = (e: HAEntity) => (e.last_changed ? Date.parse(e.last_changed) : NaN);

/**
 * The family's live safety alerts: every smoke, leak, gas and CO binary
 * sensor Home Assistant reports as `on` (`isSafetyAlert`), out of the family's
 * one poll (`["ha-states", familyId]`, hooks/use-ha-states.ts). The server
 * puts every such detector in that answer while the banner is on
 * (lib/ha/used-entities.ts), so there is no request of its own.
 *
 * Mounted for the life of the app (providers.tsx), it keeps that poll going
 * while the screensaver is up: the poll pauses only in a hidden tab, and a
 * wall screen under its screensaver is not hidden.
 *
 * Nothing is asked with the family's `ha_safety_alerts` switched off, until
 * that setting has been read, or with Home Assistant not connected (the poll's
 * own rule); the setting itself is read only once Home Assistant is
 * connected. A setting that cannot be read counts as on: missing is on.
 * `enabled: false` asks nothing either, for a route that has no banner.
 *
 * The catalogue and the rooms, for a detector's own name and room, are asked
 * for only while something is going off.
 */
export function useSafetyAlerts({
  enabled = true,
  feedAllClear = false,
}: {
  enabled?: boolean;
  /**
   * This reader feeds the all clear (useSafetyAllClear). Only one does: the
   * provider's, mounted for the life of the app. Another reader, enabled or
   * not, must not end an alarm the provider is following.
   */
  feedAllClear?: boolean;
} = {}): SafetyAlerts {
  // Connected now, not merely once: a disconnect during an alert must take
  // the banner (and its hold on the screensaver) down with it, cache or not.
  const connected = isHaConnected(useHomeAssistantStatus().data);
  // Kept fresh by the change feed (use-realtime.ts invalidates every setting).
  // Read only with Home Assistant connected: a family without one asks nothing.
  const setting = useSetting<unknown>(SETTINGS_KEYS.haSafetyAlerts, null, { enabled: enabled && connected });
  const on = enabled && connected && (setting.isSuccess ? safetyAlertsOn(setting.data) : setting.isError);
  const states = useHaStates(on);

  const going = useMemo(() => {
    if (!on || !states.data) return [];
    return Array.from(states.data.byId.values())
      .filter(isSafetyAlert)
      .sort((a, b) => {
        const sa = sinceOf(a);
        const sb = sinceOf(b);
        if (sa !== sb) {
          if (Number.isNaN(sa)) return 1;
          if (Number.isNaN(sb)) return -1;
          return sa - sb;
        }
        return a.entity_id.localeCompare(b.entity_id);
      });
  }, [on, states.data]);

  const any = going.length > 0;
  const catalogue = useCatalogue({ enabled: any });
  const rooms = useRooms({ enabled: any });

  const alerts = useMemo(
    () =>
      going.map((entity): SafetyAlert => {
        const item = catalogue.data.find((i) => i.kind === "ha_entity" && i.entity_id === entity.entity_id);
        const friendly = entity.attributes?.friendly_name;
        const name =
          item?.name || entity.name || (typeof friendly === "string" && friendly) || entity.entity_id;
        const room = item?.room_id ? rooms.data.find((r) => r.id === item.room_id)?.name : undefined;
        return {
          entityId: entity.entity_id,
          name,
          deviceClass: entity.attributes?.device_class as SafetyAlertClass,
          ...(room ? { room } : {}),
          ...(entity.last_changed ? { since: entity.last_changed } : {}),
        };
      }),
    [going, catalogue.data, rooms.data],
  );

  const tokenRejected = states.data?.tokenRejected ?? false;
  const failed = states.isError && any;
  const stale = on && (tokenRejected || failed);
  const result = useMemo(() => (!on ? NONE : { alerts, stale }), [on, alerts, stale]);

  // The all clear's memory (lib/ha/safety-all-clear.ts) hears every answer
  // the feeding reader sees. Confirmed only when Home Assistant answered this
  // time: a failed poll or a refused token leaves the last answer in the
  // cache, which is "not confirmed", never "all clear".
  const confirmed = on && states.isSuccess && !!states.data && !tokenRejected;
  const byId = states.data?.byId;
  useEffect(() => {
    if (!feedAllClear) return;
    observe({
      alerts: result.alerts,
      confirmed,
      stateOf: (id) => byId?.get(id),
      now: Date.now(),
    });
  }, [feedAllClear, result.alerts, confirmed, byId]);

  return result;
}

/**
 * The all clear's state, in memory only: a page reload has none. One store
 * for the app, so the banner that draws it, the screensaver it holds off and
 * the desktop app's display all see the same one, and a tap that dismisses
 * it dismisses it everywhere.
 */
const useTracker = create<{ t: SafetyTracker }>(() => ({ t: NO_TRACKER }));

function observe(o: SafetyObservation) {
  useTracker.setState((s) => {
    const next = observeSafety(s.t, o);
    return next === s.t ? s : { t: next };
  });
}

/** The all clear to show, by the clock now. */
function shownNow(t: SafetyTracker): AllClear | null {
  return shownAllClear(t, Date.now());
}

/** Takes the all clear down once its two minutes are up at `now`. */
export function expireSafetyAllClear(now: number = Date.now()) {
  useTracker.setState((s) => (s.t.allClear && !shownAllClear(s.t, now) ? { t: dismissAllClear(s.t) } : s));
}

function dismiss() {
  useTracker.setState((s) => (s.t.allClear ? { t: dismissAllClear(s.t) } : s));
}

/**
 * The "all clear" after the last smoke, leak, gas or CO alarm stopped
 * (lib/ha/safety-all-clear.ts): up for two minutes, or until `dismiss`.
 * It reads what the provider's useSafetyAlerts({ feedAllClear: true }) feeds in.
 */
export function useSafetyAllClear(): { allClear: AllClear | null; dismiss: () => void } {
  const tracker = useTracker((s) => s.t);
  // Past its time it is not shown, whether or not the timer below has fired
  // (a suspended tab, a throttled timer).
  const allClear = shownNow(tracker);
  useEffect(() => {
    if (!allClear) return;
    const id = setTimeout(() => expireSafetyAllClear(), Math.max(0, allClear.until - Date.now()));
    return () => clearTimeout(id);
  }, [allClear]);
  return { allClear, dismiss };
}

/** The entity behind an alert, as the family's poll last read it (for the detail sheet). */
export function useSafetyEntity(entityId: string | null): HAEntity | undefined {
  const states = useHaStates(false);
  return entityId ? states.data?.byId.get(entityId) : undefined;
}
