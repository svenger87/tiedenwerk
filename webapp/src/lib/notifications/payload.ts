import { formatEventTime } from "./format";
import type { getPushTranslator } from "./messages";
import { TODO_REMINDER_TAG } from "./delivery";
import { REWARD_DECIDED, REWARD_REQUESTED, rewardPushPayload, shortList, type PushT } from "./rewards";

/** A row of scheduled_notifications, as the jobs that send it read it. */
export interface QueuedNotification {
  id: string;
  family_id: string;
  notification_type: string;
  scheduled_for: string;
  title: string;
  body: string | null;
  data: Record<string, string> | null;
  related_entity_type: string | null;
  related_entity_id: string | null;
  processed: boolean;
}

/** Every entry on a line of its own; one alone as it is. */
const completeList = (entries: string[]) => entries.length === 1 ? entries[0] : entries.map((entry) => `– ${entry}`).join("\n");

/**
 * What a batch of queued notifications says. A mail says what the push says;
 * only its lists are complete, one entry to a line, and name the time of each
 * event.
 */
export function buildNotificationPayload(
  type: string,
  notifications: QueuedNotification[],
  t: ReturnType<typeof getPushTranslator>,
  clockLocale: string,
  timeZone: string,
  medium: "push" | "mail" = "push",
): { title: string; body: string; tag: string; url: string } {
  const list = (entries: string[]) => medium === "mail" ? completeList(entries) : shortList(entries, t as unknown as PushT);
  switch (type) {
    case "shopping_collaborative": {
      const items = notifications.map((n) => n.data?.item_name || n.body || "");
      const title = items.length === 1 ? t("newItemOne") : t("newItemMany", { count: items.length });
      const body = list(items);
      // /einkaufen (not /shopping) so iOS scope-matches an installed
      // Shopping PWA on tap. The URL is rewritten to /shopping content
      // server-side; the URL itself stays /einkaufen for the PWA-launch
      // detection. See next.config.mjs's rewrites block.
      return { title, body, tag: "shopping-update", url: "/einkaufen" };
    }

    case "todo_assigned": {
      const items = notifications.map((n) => {
        const todoTitle = n.data?.todo_title || n.body || "";
        const personName = n.data?.person_name;
        return personName ? `${todoTitle} → ${personName}` : todoTitle;
      });
      const title = items.length === 1 ? t("todoAssignedOne") : t("todoAssignedMany", { count: items.length });
      const body = list(items);
      return { title, body, tag: "todo-update", url: "/todos" };
    }

    case "todo_created": {
      const items = notifications.map((n) => n.data?.todo_title || n.body || "");
      const title = items.length === 1 ? t("todoNewOne") : t("todoNewMany", { count: items.length });
      const body = list(items);
      return { title, body, tag: "todo-update", url: "/todos" };
    }

    case "calendar_reminder": {
      // Calendar reminders fire one-per-event by design; the batch is
      // typically 1 row, occasionally several if multiple events start
      // at the same time. Render a list when batched.
      if (notifications.length === 1) {
        const n = notifications[0];
        const eventTime = n.data?.start_at as string | undefined;
        const timeStr = eventTime ? formatEventTime(eventTime, clockLocale, timeZone) : null;
        return {
          title: n.title || t("eventFallbackTitle"),
          body: timeStr ? t("eventStartsAt", { time: timeStr }) : t("eventStartsSoon"),
          // Tag uses event ID so a re-fired notification for the same event
          // replaces the previous toast rather than stacking.
          tag: `calendar-${n.related_entity_id ?? n.id}`,
          url: "/calendar",
        };
      }
      // Multiple events starting around the same time
      const titles = notifications.map((n) => {
        const title = n.title || t("eventFallbackTitle");
        return medium === "mail" && n.data?.start_at
          ? `${formatEventTime(n.data.start_at, clockLocale, timeZone)} ${title}`
          : title;
      });
      return {
        title: t("eventsMany", { count: notifications.length }),
        body: list(titles),
        tag: "calendar-reminders",
        url: "/calendar",
      };
    }

    case "todo_reminder": {
      // Enqueued by /api/cron/todo-reminders, one row per family and day.
      const n = notifications[0];
      let titles: string[] = [];
      try {
        titles = JSON.parse(n.data?.titles_json ?? "[]");
      } catch {
        titles = [];
      }
      return {
        title: t("todoDueTitle", { count: titles.length }),
        body: list(titles),
        tag: `${TODO_REMINDER_TAG}${n.data?.day ?? n.scheduled_for.slice(0, 10)}`,
        url: "/todos",
      };
    }

    case "birthday_reminder": {
      // Enqueued by /api/cron/birthday-reminders, one row per birthday.
      // n.title is the person's name; n.data.days_until is a string
      // (JSONB round-trip) with 0 meaning "today".
      if (notifications.length === 1) {
        const n = notifications[0];
        const name = n.title || (n.data?.name as string | undefined) || "";
        const daysUntil = Number(n.data?.days_until ?? 0);
        const body = daysUntil <= 0 ? t("birthdayToday") : t("birthdayBody", { count: daysUntil });
        return {
          title: t("birthdayTitle", { name }),
          body,
          tag: `birthday-${n.related_entity_id ?? n.id}`,
          url: "/birthdays",
        };
      }
      // Multiple birthdays land in the same batch (rare, but possible
      // when several people share a notify-days-before offset).
      // Today's come apart from those ahead (batchKey).
      const names = notifications.map((n) => n.title || (n.data?.name as string | undefined) || "");
      const today = notifications[0].data?.days_until === "0";
      return {
        title: t(today ? "birthdaysTodayMany" : "birthdaysMany", { count: notifications.length }),
        body: list(names),
        tag: today ? "birthday-reminders-today" : "birthday-reminders",
        url: "/birthdays",
      };
    }

    case "meal_prep_reminder": {
      // Enqueued by /api/cron/meal-prep-reminders, one row per family per
      // day — tomorrow's meal-plan entries are already pre-joined into a
      // single row's data.titles_json, so this always renders notifications[0].
      const n = notifications[0];
      let titles: string[] = [];
      try {
        titles = JSON.parse((n.data?.titles_json as string | undefined) ?? "[]");
      } catch {
        titles = [];
      }
      const body = list(titles);
      return {
        title: t("mealPrepTitle"),
        body,
        tag: "meal-prep-reminder",
        url: "/meals",
      };
    }

    case "camera_live": {
      // Enqueued by show_camera (#335), one row per call. When two calls land
      // in one tick — two rings — the newest is the camera the screens show
      // now. The title at insert time is a fallback for a NOT NULL column.
      const n = notifications[notifications.length - 1];
      const camera = (n.data?.camera_name as string | undefined) || n.title;
      const cameraId = n.data?.camera_id as string | undefined;
      return {
        title: t("cameraLiveTitle", { camera }),
        body: t("cameraLiveBody"),
        // One tag for all of them: a second ring replaces the first push
        // rather than stacking another under it.
        tag: "camera-live",
        url: cameraId ? `/cameras?live=${encodeURIComponent(cameraId)}` : "/cameras",
      };
    }

    case "timer": {
      // Enqueued by /api/timers' POST, one row per timer. `data.label` is only
      // present when the timer has one (see that route) — the title written
      // at insert time is an English fallback for a NOT NULL column, not what
      // gets sent; this renders the real, locale-aware push.
      if (notifications.length === 1) {
        const n = notifications[0];
        const label = n.data?.label as string | undefined;
        return {
          title: label ? t("timerReadyTitle", { label }) : t("timerFinishedTitle"),
          body: t("timerBody"),
          // Its own tag: a timer ringing must not replace an unrelated push
          // (or be replaced by one) just because both used a shared tag.
          tag: `timer-${n.related_entity_id ?? n.id}`,
          url: "/",
        };
      }
      // Several timers due in the same 30-second tick — the cron interval,
      // not something a household is likely to do on purpose, but two
      // presets tapped a few seconds apart can still land together.
      const labels = notifications.map(
        (n) => (n.data?.label as string | undefined) || t("timerFinishedTitle"),
      );
      return {
        title: t("timersManyTitle", { count: notifications.length }),
        body: list(labels),
        tag: "timer-alerts",
        url: "/",
      };
    }

    case REWARD_REQUESTED:
    case REWARD_DECIDED:
      // One child's request, or one child's answers: lib/notifications/rewards.ts.
      return rewardPushPayload(type, notifications, t as unknown as PushT, list);

    default: {
      const title = notifications[0].title;
      const body = notifications.map((n) => n.body).filter(Boolean).join(", ");
      return { title, body, tag: "notification", url: "/" };
    }
  }
}
