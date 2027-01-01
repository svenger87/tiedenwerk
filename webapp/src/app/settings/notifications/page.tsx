"use client";

import { Bell, CheckCheck, ShoppingCart, Moon, Send, AlertCircle, CheckCircle2, ListTodo, CalendarClock, Cake, ChefHat, Gift } from "lucide-react";
import { useTranslations } from "next-intl";
import { BusyIcon } from "@/components/busy-icon";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PageHeader } from "@/components/page-header";
import { IntegrationConfigHint } from "@/components/integration-config-hint";
import { useEffect, useState } from "react";
import {
  usePushServerConfigured,
  sendTestNotification,
} from "@/hooks/use-push-notifications";
import {
  useNotificationPreferences,
  useUpdateNotificationPreferences,
  DEFAULT_NOTIFICATION_PREFERENCES,
} from "@/hooks/use-notification-preferences";
import { useFamilyStore } from "@/stores/family-store";
import { HTTPS_GUIDE_URL } from "@/lib/https-guide";
import { useDevicePush } from "@/hooks/use-device-push";
import { useDeviceNotifications, useMarkNotificationsRead } from "@/hooks/use-device-notifications";
import { NotificationOverviewList } from "@/components/notifications/notification-list";
import { isUnread, SettingsLoadGate } from "@/components/settings/settings-load-gate";

export default function NotificationSettingsPage() {
  const t = useTranslations("settings.notifications");
  const { family, device } = useFamilyStore();
  const {
    isSupported,
    unsupportedReason,
    permission,
    isSubscribed,
    isLoading: pushLoading,
    error: pushError,
    subscribe,
    unsubscribe,
    desktop,
  } = useDevicePush(t("desktopFailed"));

  const serverConfigured = usePushServerConfigured();

  const prefsQuery = useNotificationPreferences();
  const { data: preferences } = prefsQuery;
  const updatePreferences = useUpdateNotificationPreferences();

  const [testSending, setTestSending] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; error?: string } | null>(null);

  const handleTestNotification = async () => {
    if (!device?.id || !family?.id) {
      setTestResult({ success: false, error: t("testErrorMissing") });
      return;
    }

    setTestSending(true);
    setTestResult(null);
    const result = await sendTestNotification(device.id, family.id);
    setTestResult(result);
    setTestSending(false);
    if (result.success) {
      setTimeout(() => setTestResult(null), 5000);
    }
  };

  const handleToggleSubscription = async () => {
    if (isSubscribed) {
      await unsubscribe();
    } else {
      await subscribe();
    }
  };

  const handlePreferenceChange = (key: string, value: boolean | string | number) => {
    updatePreferences.mutate({ [key]: value });
  };

  const prefs = preferences ?? DEFAULT_NOTIFICATION_PREFERENCES;

  if (isUnread(prefsQuery)) {
    return (
      <main id="main-content" className="min-h-page p-4 md:p-8 md:pt-20 relative safe-area-inset">
        <div className="relative z-10 max-w-3xl mx-auto">
          <PageHeader icon={Bell} title={t("title")} subtitle={t("subtitle")} className="mb-5" />
          <SettingsLoadGate queries={[prefsQuery]} />
        </div>
      </main>
    );
  }

  return (
    <main id="main-content" className="min-h-page p-4 md:p-8 md:pt-20 relative safe-area-inset">
      <div className="relative z-10 max-w-3xl mx-auto">
        <PageHeader
          icon={Bell}
          title={t("title")}
          subtitle={t("subtitle")}
          className="mb-5 [&_h1]:whitespace-normal [&_h1]:[overflow-wrap:anywhere] max-[400px]:[&_h1]:text-lg"
        />

        {/* Server-side push config: VAPID keys missing in .env. Independent
            of browser support — surfaces the real reason push won't work on
            a fresh install where Node.js wasn't available at setup time. */}
        {serverConfigured === false && (
          <IntegrationConfigHint
            title={t("vapidMissingTitle")}
            description={t("vapidMissingDescription")}
            docsHref="https://github.com/svenger87/tiedenwerk/wiki/Notifications"
            docsLabel={t("vapidDocsLabel")}
          />
        )}

        {/* This device's notifications, the bell's list (#282): where they are
            read on a device that left the bell out of its navigation. */}
        <NotificationOverviewSection />

        <EmailNotificationSettings />

        {/* Push Subscription Status */}
        <div id="push" data-setting="push"
          className="mb-6"
        >
          <h2 className="text-sm font-medium text-muted-foreground mb-3 px-1">
            {t("pushStatusHeading")}
          </h2>
          <Card className="p-4">
            {!isSupported ? (
              <div className="flex items-start gap-3 text-muted-foreground">
                <AlertCircle className="size-5 text-warning shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium">
                    {unsupportedReason === "no-https"
                      ? t("unsupportedHttpsTitle")
                      : unsupportedReason === "ios-not-installed"
                      ? t("unsupportediOSTitle")
                      : t("unsupportedTitle")}
                  </p>
                  <p className="text-sm">
                    {unsupportedReason === "no-https"
                      ? t("unsupportedHttpsDescription")
                      : unsupportedReason === "ios-not-installed"
                      ? t("unsupportediOSDescription")
                      : t("unsupportedDescription")}
                  </p>
                  {(unsupportedReason === "no-https" || unsupportedReason === "ios-not-installed") && (
                    <a
                      href={
                        unsupportedReason === "no-https"
                          ? HTTPS_GUIDE_URL
                          : "https://github.com/svenger87/tiedenwerk/wiki/Notifications#ios-safari"
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-primary hover:underline mt-2 inline-block"
                    >
                      {t("unsupportedDocsLabel")}
                    </a>
                  )}
                </div>
              </div>
            ) : desktop.available && desktop.systemPermission === "unsupported" ? (
              // macOS refuses notifications for this build of the app
              // outright (RFC-025 §14.6): no switch that silently does nothing.
              <div className="flex items-start gap-3 text-muted-foreground" data-testid="desktop-notifications-unsupported">
                <AlertCircle className="size-5 text-warning shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium">{t("desktopMacUnsupportedTitle")}</p>
                  <p className="text-sm">{t("desktopMacUnsupportedDescription")}</p>
                  <a
                    href="https://github.com/svenger87/tiedenwerk/wiki/Notifications#desktop-app"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-primary hover:underline mt-2 inline-block"
                  >
                    {t("unsupportedDocsLabel")}
                  </a>
                </div>
              </div>
            ) : permission === "denied" ? (
              <div className="flex items-center gap-3 text-muted-foreground">
                <AlertCircle className="size-5 text-destructive" />
                <div>
                  <p className="font-medium">{t("blockedTitle")}</p>
                  <p className="text-sm">
                    {t("blockedDescription")}
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                <div className="flex items-center justify-between gap-3 [overflow-wrap:anywhere]">
                  <div className="flex items-center gap-3">
                    <div className={`size-3 rounded-full ${
                      isSubscribed ? "bg-success animate-pulse" : "bg-muted-foreground"
                    }`} />
                    <div>
                      <Label className="font-medium">{desktop.available ? t("desktopLabel") : t("pushLabel")}</Label>
                      <p className="text-xs text-muted-foreground">
                        {desktop.available
                          ? isSubscribed
                            ? t("desktopReceiving")
                            : t("desktopEnable")
                          : isSubscribed
                          ? t("pushReceiving")
                          : t("pushEnable")}
                      </p>
                    </div>
                  </div>
                  <Switch
                    data-testid="notifications-switch"
                    aria-label={desktop.available ? t("desktopLabel") : t("pushLabel")}
                    checked={isSubscribed}
                    onCheckedChange={handleToggleSubscription}
                    disabled={pushLoading}
                  />
                </div>

                {pushError && (
                  <p className="text-sm text-destructive">{pushError}</p>
                )}

                {desktop.available && (
                  <div className="flex flex-col gap-1 text-xs text-muted-foreground" data-testid="desktop-notifications-note">
                    {device?.is_kiosk && <p>{t("desktopWallScreen")}</p>}
                    {desktop.systemPermission === "denied" && (
                      <p className="text-destructive">{t("desktopMacDenied")}</p>
                    )}
                    {desktop.systemPermission === "pending" && <p>{t("desktopMacPending")}</p>}
                    {desktop.systemPermission === "error" && (
                      <p className="text-destructive">{t("desktopMacError")}</p>
                    )}
                    {isSubscribed && (
                      <p>
                        {desktop.background === "tray"
                          ? t("desktopBackgroundTray")
                          : desktop.background === "dock"
                          ? t("desktopBackgroundDock")
                          : t("desktopBackgroundNone")}
                      </p>
                    )}
                  </div>
                )}

                {isSubscribed && (
                  <div className="pt-2 border-t border-border/50 flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={handleTestNotification}
                        disabled={testSending}
                      >
                        <BusyIcon busy={testSending} icon={Send} className="size-4 mr-2" />
                        {t("testButton")}
                      </Button>
                      {testResult?.success && (
                        <span className="text-sm text-success-strong flex items-center gap-1">
                          <CheckCircle2 className="size-4" />
                          {t("testSuccess")}
                        </span>
                      )}
                    </div>
                    {testResult && !testResult.success && testResult.error && (
                      <p className="text-sm text-destructive flex items-center gap-1">
                        <AlertCircle className="size-4 flex-shrink-0" />
                        {testResult.error}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </Card>
        </div>

        {/* Shopping Notifications */}
        <div id="shopping" data-setting="shopping"
          className="mb-6"
        >
          <h2 className="text-sm font-medium text-muted-foreground mb-3 px-1">
            {t("shoppingHeading")}
          </h2>
          <Card className={`p-4 ${!isSubscribed ? "bg-muted/40" : ""}`}>
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-3 [overflow-wrap:anywhere]">
                <div className="flex items-center gap-3">
                  <ShoppingCart className="size-5 shrink-0 text-primary" />
                  <div>
                    <Label className="font-medium">{t("shoppingNewItemsLabel")}</Label>
                    <p className="text-xs text-muted-foreground">
                      {t("shoppingNewItemsDescription")}
                    </p>
                  </div>
                </div>
                <Switch
                  aria-label={t("shoppingNewItemsDescription")}
                  checked={isSubscribed && (prefs.shopping_collaborative ?? false)}
                  onCheckedChange={(checked) =>
                    handlePreferenceChange("shopping_collaborative", checked)
                  }
                  disabled={!isSubscribed || updatePreferences.isPending}
                />
              </div>

              <div className="flex items-center justify-between gap-3 [overflow-wrap:anywhere]">
                <div className="flex items-center gap-3">
                  <Bell className="size-5 shrink-0 text-primary" />
                  <div>
                    <Label className="font-medium">{t("shoppingRemindersLabel")}</Label>
                    <p className="text-xs text-muted-foreground">
                      {t("shoppingRemindersDescription")}
                    </p>
                  </div>
                </div>
                <Switch
                  aria-label={t("shoppingRemindersDescription")}
                  checked={isSubscribed && (prefs.shopping_reminders ?? false)}
                  onCheckedChange={(checked) =>
                    handlePreferenceChange("shopping_reminders", checked)
                  }
                  disabled={!isSubscribed || updatePreferences.isPending}
                />
              </div>
            </div>
          </Card>
        </div>

        {/* Todo Notifications */}
        <div id="tasks" data-setting="tasks"
          className="mb-6"
        >
          <h2 className="text-sm font-medium text-muted-foreground mb-3 px-1">
            {t("todoHeading")}
          </h2>
          <Card className={`p-4 ${!isSubscribed ? "bg-muted/40" : ""}`}>
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-3 [overflow-wrap:anywhere]">
                <div className="flex items-center gap-3">
                  <ListTodo className="size-5 shrink-0 text-primary" />
                  <div>
                    <Label className="font-medium">{t("todoNewLabel")}</Label>
                    <p className="text-xs text-muted-foreground">
                      {t("todoNewDescription")}
                    </p>
                  </div>
                </div>
                <Switch
                  aria-label={t("todoNewDescription")}
                  checked={isSubscribed && (prefs.todo_collaborative ?? false)}
                  onCheckedChange={(checked) =>
                    handlePreferenceChange("todo_collaborative", checked)
                  }
                  disabled={!isSubscribed || updatePreferences.isPending}
                />
              </div>

              <div className="flex items-center justify-between gap-3 [overflow-wrap:anywhere]">
                <div className="flex items-center gap-3">
                  <Bell className="size-5 shrink-0 text-primary" />
                  <div>
                    <Label className="font-medium">{t("todoReminderLabel")}</Label>
                    <p className="text-xs text-muted-foreground">
                      {t("todoReminderDescription")}
                    </p>
                  </div>
                </div>
                <Switch
                  aria-label={t("todoReminderDescription")}
                  checked={isSubscribed && (prefs.todo_reminders ?? false)}
                  onCheckedChange={(checked) =>
                    handlePreferenceChange("todo_reminders", checked)
                  }
                  disabled={!isSubscribed || updatePreferences.isPending}
                />
              </div>
            </div>
          </Card>
        </div>

        {/* Calendar Reminders */}
        <div id="calendar" data-setting="calendar"
          className="mb-6"
        >
          <h2 className="text-sm font-medium text-muted-foreground mb-3 px-1">
            {t("calendarHeading")}
          </h2>
          <Card className={`p-4 ${!isSubscribed ? "bg-muted/40" : ""}`}>
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-3 [overflow-wrap:anywhere]">
                <div className="flex items-center gap-3">
                  <CalendarClock className="size-5 shrink-0 text-primary" />
                  <div>
                    <Label className="font-medium">{t("calendarLabel")}</Label>
                    <p className="text-xs text-muted-foreground">
                      {t("calendarDescription")}
                    </p>
                  </div>
                </div>
                <Switch
                  aria-label={t("calendarDescription")}
                  checked={isSubscribed && (prefs.calendar_reminders ?? false)}
                  onCheckedChange={(checked) =>
                    handlePreferenceChange("calendar_reminders", checked)
                  }
                  disabled={!isSubscribed || updatePreferences.isPending}
                />
              </div>

              {prefs.calendar_reminders && (
                <div className="pt-2 border-t border-border/50 flex flex-wrap items-center gap-3">
                  <Label className="text-xs text-muted-foreground shrink-0">
                    {t("calendarMinutesLabel")}
                  </Label>
                  <Select
                    value={String(prefs.default_event_reminder_minutes ?? DEFAULT_NOTIFICATION_PREFERENCES.default_event_reminder_minutes)}
                    onValueChange={(val) =>
                      handlePreferenceChange("default_event_reminder_minutes", Number(val))
                    }
                    disabled={!isSubscribed || updatePreferences.isPending}
                  >
                    {/* The aria-label is needed: SelectValue supplies the visible text but
                        no accessible name, and a screen reader would meet an unnamed
                        combobox. */}
                    <SelectTrigger className="h-11 w-36 max-w-full" aria-label={t("calendarMinutesLabel")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="5">5 min</SelectItem>
                      <SelectItem value="15">15 min</SelectItem>
                      <SelectItem value="30">30 min</SelectItem>
                      <SelectItem value="60">60 min</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
          </Card>
        </div>

        {/* Birthday Reminders */}
        <div id="birthdays" data-setting="birthdays"
          className="mb-6"
        >
          <h2 className="text-sm font-medium text-muted-foreground mb-3 px-1">
            {t("birthdayTitle")}
          </h2>
          <Card className={`p-4 ${!isSubscribed ? "bg-muted/40" : ""}`}>
            <div className="flex items-center justify-between gap-3 [overflow-wrap:anywhere]">
              <div className="flex items-center gap-3">
                <Cake className="size-5 shrink-0 text-primary" />
                <div>
                  <Label className="font-medium">{t("birthdayRemindersLabel")}</Label>
                  <p className="text-xs text-muted-foreground">
                    {t("birthdayRemindersDescription")}
                  </p>
                </div>
              </div>
              <Switch
                aria-label={t("birthdayRemindersDescription")}
                checked={isSubscribed && (prefs.birthday_reminders ?? false)}
                onCheckedChange={(checked) =>
                  handlePreferenceChange("birthday_reminders", checked)
                }
                disabled={!isSubscribed || updatePreferences.isPending}
              />
            </div>
          </Card>
        </div>

        {/* Meal-plan preview */}
        <div className="mb-6">
          <Card className={`p-4 ${!isSubscribed ? "bg-muted/40" : ""}`}>
            <div className="flex items-center justify-between gap-3 [overflow-wrap:anywhere]">
              <div className="flex items-center gap-3">
                <ChefHat className="size-5 shrink-0 text-primary" />
                <div>
                  <Label className="font-medium">{t("mealPrepLabel")}</Label>
                  <p className="text-xs text-muted-foreground">
                    {t("mealPrepDescription")}
                  </p>
                </div>
              </div>
              <Switch
                aria-label={t("mealPrepDescription")}
                checked={isSubscribed && (prefs.meal_prep_reminders ?? false)}
                onCheckedChange={(checked) =>
                  handlePreferenceChange("meal_prep_reminders", checked)
                }
                disabled={!isSubscribed || updatePreferences.isPending}
              />
            </div>
          </Card>
        </div>

        {/* Reward requests (RFC-017): a child asked, or a child's request was
            answered. One switch for both, per device: a parent's phone gets
            the first, a child's own device the second. */}
        <div id="rewards" data-setting="rewards"
          className="mb-6"
        >
          <h2 className="text-sm font-medium text-muted-foreground mb-3 px-1">
            {t("rewardsHeading")}
          </h2>
          <Card className={`p-4 ${!isSubscribed ? "bg-muted/40" : ""}`}>
            <div className="flex items-center justify-between gap-3 [overflow-wrap:anywhere]">
              <div className="flex items-center gap-3">
                <Gift className="size-5 shrink-0 text-primary" />
                <div>
                  <Label className="font-medium">{t("rewardsLabel")}</Label>
                  <p className="text-xs text-muted-foreground">
                    {t("rewardsDescription")}
                  </p>
                </div>
              </div>
              <Switch
                aria-label={t("rewardsDescription")}
                data-testid="reward-requests-switch"
                checked={isSubscribed && prefs.reward_requests !== false}
                onCheckedChange={(checked) =>
                  handlePreferenceChange("reward_requests", checked)
                }
                disabled={!isSubscribed || updatePreferences.isPending}
              />
            </div>
          </Card>
        </div>

        {/* Quiet Hours */}
        <div id="quiet-hours" data-setting="quiet-hours"
          className="mb-6"
        >
          <h2 className="text-sm font-medium text-muted-foreground mb-3 px-1">
            {t("quietHoursHeading")}
          </h2>
          <Card className={`p-4 ${!isSubscribed ? "bg-muted/40" : ""}`}>
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-3 [overflow-wrap:anywhere]">
                <div className="flex items-center gap-3">
                  <Moon className="size-5 shrink-0 text-primary" />
                  <div>
                    <Label className="font-medium">{t("quietHoursLabel")}</Label>
                    <p className="text-xs text-muted-foreground">
                      {t("quietHoursDescription")}
                    </p>
                  </div>
                </div>
                <Switch
                  aria-label={t("quietHoursDescription")}
                  checked={isSubscribed && (prefs.quiet_hours_enabled ?? false)}
                  onCheckedChange={(checked) =>
                    handlePreferenceChange("quiet_hours_enabled", checked)
                  }
                  disabled={!isSubscribed || updatePreferences.isPending}
                />
              </div>

              {prefs.quiet_hours_enabled && (
                <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-border/50">
                  <div className="flex-1">
                    <Label htmlFor="quiet-hours-from" className="text-xs text-muted-foreground">{t("quietHoursFromLabel")}</Label>
                    <Input id="quiet-hours-from"
                      type="time"
                      value={prefs.quiet_hours_start ?? ""}
                      onChange={(e) =>
                        handlePreferenceChange("quiet_hours_start", e.target.value)
                      }
                      disabled={!isSubscribed || updatePreferences.isPending}
                      className="mt-1"
                    />
                  </div>
                  <div className="flex-1">
                    <Label htmlFor="quiet-hours-until" className="text-xs text-muted-foreground">{t("quietHoursUntilLabel")}</Label>
                    <Input id="quiet-hours-until"
                      type="time"
                      value={prefs.quiet_hours_end ?? ""}
                      onChange={(e) =>
                        handlePreferenceChange("quiet_hours_end", e.target.value)
                      }
                      disabled={!isSubscribed || updatePreferences.isPending}
                      className="mt-1"
                    />
                  </div>
                </div>
              )}
            </div>
          </Card>
        </div>

        {/* Info Section */}
        <div>
          <Card className="p-4">
            <h3 className="font-medium mb-2">{t("infoHeading")}</h3>
            <ul className="text-sm text-muted-foreground flex flex-col gap-1.5">
              <li className="flex items-start gap-2">
                <span className="text-primary">•</span>
                {t("info1")}
              </li>
              <li className="flex items-start gap-2">
                <span className="text-primary">•</span>
                {t("info2")}
              </li>
              <li className="flex items-start gap-2">
                <span className="text-primary">•</span>
                {t("info3")}
              </li>
              <li className="flex items-start gap-2">
                <span className="text-primary">•</span>
                {t("info4")}
              </li>
            </ul>
          </Card>
        </div>
      </div>
    </main>
  );
}

/**
 * The notifications this device got in the last 14 days, the same list the
 * bell opens. A device that switched the bell off under Settings → Navigation
 * reads them here; every other device can too.
 */
function NotificationOverviewSection() {
  const t = useTranslations("settings.notifications");
  const tArea = useTranslations("notificationArea");
  const { unread } = useDeviceNotifications();
  const mark = useMarkNotificationsRead();
  return (
    <div id="overview" data-setting="overview"
      className="mb-6"
    >
      <div className="mb-3 flex items-center justify-between gap-3 px-1">
        <h2 className="text-sm font-medium text-muted-foreground">{t("overviewHeading")}</h2>
        {unread > 0 && (
          <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => mark.mutate(null)} data-testid="notifications-mark-all">
            <CheckCheck className="size-4" aria-hidden="true" />
            {tArea("markAllRead")}
          </Button>
        )}
      </div>
      <Card className="gap-0 p-2" data-testid="notification-overview">
        <p className="px-3 pt-1 pb-2 text-sm text-muted-foreground">{tArea("description")}</p>
        <div className="flex max-h-[28rem] flex-col gap-1 overflow-y-auto">
          <NotificationOverviewList />
        </div>
      </Card>
    </div>
  );
}


function EmailNotificationSettings() {
  const t = useTranslations("settings.notifications");
  const [loading, setLoading] = useState(true);
  const [savingPerson, setSavingPerson] = useState(false);
  const [savingSmtp, setSavingSmtp] = useState(false);
  const [testing, setTesting] = useState(false);
  const [message, setMessage] = useState("");
  const [person, setPerson] = useState<{
    email: string; email_notifications_enabled: boolean;
    email_shopping_collaborative: boolean; email_todo_collaborative: boolean;
    email_todo_reminders: boolean; email_calendar_reminders: boolean;
    email_birthday_reminders: boolean; email_meal_prep_reminders: boolean;
    email_reward_requests: boolean;
  } | null>(null);
  const [smtp, setSmtp] = useState({ host: "", port: "587", username: "", password: "", fromAddress: "", fromName: "Tiedenwerk", configured: false });

  useEffect(() => {
    let active = true;
    fetch("/api/notifications/email-settings", { cache: "no-store" })
      .then(async response => {
        if (!response.ok) throw new Error("load_failed");
        return response.json();
      })
      .then(data => {
        if (!active) return;
        setPerson(data.person ? {
          email: data.person.email ?? "", email_notifications_enabled: Boolean(data.person.email_notifications_enabled),
          email_shopping_collaborative: data.person.email_shopping_collaborative !== false,
          email_todo_collaborative: data.person.email_todo_collaborative !== false,
          email_todo_reminders: data.person.email_todo_reminders !== false,
          email_calendar_reminders: data.person.email_calendar_reminders !== false,
          email_birthday_reminders: data.person.email_birthday_reminders !== false,
          email_meal_prep_reminders: data.person.email_meal_prep_reminders !== false,
          email_reward_requests: data.person.email_reward_requests !== false,
        } : null);
        setSmtp({ host: data.smtp.host, port: String(data.smtp.port), username: data.smtp.username, password: "", fromAddress: data.smtp.fromAddress, fromName: data.smtp.fromName, configured: data.smtp.configured });
      })
      .catch(() => { if (active) setMessage("loadFailed"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const savePerson = async () => {
    if (!person) return;
    setSavingPerson(true); setMessage("");
    try {
      const response = await fetch("/api/notifications/email-settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ person }) });
      if (!response.ok) throw new Error("save_failed");
      setMessage("person_saved");
    } catch { setMessage("saveFailed"); }
    finally { setSavingPerson(false); }
  };

  const saveSmtp = async () => {
    setSavingSmtp(true); setMessage("");
    try {
      const response = await fetch("/api/notifications/email-settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ smtp: { host: smtp.host, port: Number(smtp.port), username: smtp.username, password: smtp.password, fromAddress: smtp.fromAddress, fromName: smtp.fromName } }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error ?? "smtp_save_failed");
      setSmtp(current => ({ ...current, password: "", configured: true }));
      setMessage("smtp_saved");
    } catch (error) { setMessage(error instanceof Error && error.message === "smtp_password_required" ? "smtpPasswordRequired" : "saveFailed"); }
    finally { setSavingSmtp(false); }
  };

  const sendTest = async () => {
    setTesting(true); setMessage("");
    try {
      const response = await fetch("/api/notifications/email-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: person?.email }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error ?? "smtp_test_failed");
      setMessage("test_sent");
    } catch { setMessage("smtpTestFailed"); }
    finally { setTesting(false); }
  };

  return (
    <div id="email-notifications" data-setting="email-notifications" className="mb-6">
      <h2 className="text-sm font-medium text-muted-foreground mb-3 px-1">{t("emailHeading")}</h2>
      <Card className="p-4 flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">{t("emailDescription")}</p>
        {loading ? <p className="text-sm text-muted-foreground">…</p> : person ? <>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="email-notifications-enabled">{t("emailEnabledLabel")}</Label>
            <Switch id="email-notifications-enabled" checked={person.email_notifications_enabled} onCheckedChange={value => setPerson(current => current ? { ...current, email_notifications_enabled: value } : current)} />
          </div>
          <div>
            <Label htmlFor="email-notifications-address">{t("emailAddressLabel")}</Label>
            <Input id="email-notifications-address" type="email" value={person.email} onChange={event => setPerson(current => current ? { ...current, email: event.target.value } : current)} className="mt-1" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t pt-3">
            <div className="flex items-center justify-between gap-3"><Label htmlFor="email-pref-shopping">{t("emailShoppingLabel")}</Label><Switch id="email-pref-shopping" checked={person.email_shopping_collaborative} onCheckedChange={value => setPerson(current => current ? { ...current, email_shopping_collaborative: value } : current)} /></div>
            <div className="flex items-center justify-between gap-3"><Label htmlFor="email-pref-todo">{t("emailTodoLabel")}</Label><Switch id="email-pref-todo" checked={person.email_todo_collaborative} onCheckedChange={value => setPerson(current => current ? { ...current, email_todo_collaborative: value } : current)} /></div>
            <div className="flex items-center justify-between gap-3"><Label htmlFor="email-pref-todo-reminder">{t("emailTodoReminderLabel")}</Label><Switch id="email-pref-todo-reminder" checked={person.email_todo_reminders} onCheckedChange={value => setPerson(current => current ? { ...current, email_todo_reminders: value } : current)} /></div>
            <div className="flex items-center justify-between gap-3"><Label htmlFor="email-pref-calendar">{t("emailCalendarLabel")}</Label><Switch id="email-pref-calendar" checked={person.email_calendar_reminders} onCheckedChange={value => setPerson(current => current ? { ...current, email_calendar_reminders: value } : current)} /></div>
            <div className="flex items-center justify-between gap-3"><Label htmlFor="email-pref-birthday">{t("emailBirthdayLabel")}</Label><Switch id="email-pref-birthday" checked={person.email_birthday_reminders} onCheckedChange={value => setPerson(current => current ? { ...current, email_birthday_reminders: value } : current)} /></div>
            <div className="flex items-center justify-between gap-3"><Label htmlFor="email-pref-meal">{t("emailMealPrepLabel")}</Label><Switch id="email-pref-meal" checked={person.email_meal_prep_reminders} onCheckedChange={value => setPerson(current => current ? { ...current, email_meal_prep_reminders: value } : current)} /></div>
            <div className="flex items-center justify-between gap-3"><Label htmlFor="email-pref-rewards">{t("emailRewardsLabel")}</Label><Switch id="email-pref-rewards" checked={person.email_reward_requests} onCheckedChange={value => setPerson(current => current ? { ...current, email_reward_requests: value } : current)} /></div>
          </div>
          <div className="flex justify-end"><Button size="sm" onClick={savePerson} disabled={savingPerson}>{savingPerson ? <BusyIcon busy={savingPerson} icon={CheckCheck} /> : t("saveButton")}</Button></div>
        </> : <p className="text-sm text-muted-foreground">{t("emailNoPerson")}</p>}
        <div className="border-t pt-4 flex flex-col gap-3">
          <div><h3 className="font-medium">{t("smtpHeading")}</h3><p className="text-xs text-muted-foreground">{t("smtpDescription")}</p></div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><Label htmlFor="smtp-host">{t("smtpHostLabel")}</Label><Input id="smtp-host" value={smtp.host} onChange={e => setSmtp(v => ({ ...v, host: e.target.value, configured: false }))} /></div>
            <div><Label htmlFor="smtp-port">{t("smtpPortLabel")}</Label><Input id="smtp-port" value={smtp.port} onChange={e => setSmtp(v => ({ ...v, port: e.target.value, configured: false }))} /></div>
            <div><Label htmlFor="smtp-username">{t("smtpUsernameLabel")}</Label><Input id="smtp-username" value={smtp.username} onChange={e => setSmtp(v => ({ ...v, username: e.target.value, configured: false }))} /></div>
            <div><Label htmlFor="smtp-password">{t("smtpPasswordLabel")}</Label><Input id="smtp-password" type="password" autoComplete="new-password" value={smtp.password} onChange={e => setSmtp(v => ({ ...v, password: e.target.value, configured: false }))} /></div>
            <div><Label htmlFor="smtp-from-address">{t("smtpFromAddressLabel")}</Label><Input id="smtp-from-address" type="email" value={smtp.fromAddress} onChange={e => setSmtp(v => ({ ...v, fromAddress: e.target.value, configured: false }))} /></div>
            <div><Label htmlFor="smtp-from-name">{t("smtpFromNameLabel")}</Label><Input id="smtp-from-name" value={smtp.fromName} onChange={e => setSmtp(v => ({ ...v, fromName: e.target.value, configured: false }))} /></div>
          </div>
          <p className="text-xs text-muted-foreground">{t("smtpPasswordAgain")}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="outline" onClick={sendTest} disabled={!smtp.configured || testing || !person?.email}>{testing ? <BusyIcon busy={testing} icon={Send} /> : t("smtpTestLabel")}</Button>
            <Button size="sm" onClick={saveSmtp} disabled={savingSmtp}>{savingSmtp ? <BusyIcon busy={savingSmtp} icon={CheckCheck} /> : t("smtpSaveLabel")}</Button>
          </div>
        </div>
        {message && <p role="status" className="text-xs text-muted-foreground">{message === "person_saved" || message === "smtp_saved" || message === "test_sent" ? (message === "person_saved" ? t("personSaved") : message === "smtp_saved" ? t("smtpSaved") : t("smtpTestSent")) : message === "smtpPasswordRequired" ? t("smtpPasswordRequired") : message === "loadFailed" ? t("loadFailed") : message === "smtpTestFailed" ? t("smtpTestFailed") : t("saveFailed")}</p>}
      </Card>
    </div>
  );
}
