"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";
import { useTranslations } from "next-intl";
import { AlertCircle, Cake, CalendarClock, CheckCircle2, ChefHat, Gift, ListTodo, Bell, Mail, Send, ShoppingCart, Trash2 } from "lucide-react";
import { BusyIcon } from "@/components/busy-icon";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { announce } from "@/components/entry-mark";
import { SaveButton, useSavedFlash } from "@/components/save-button";
import { SecretField } from "@/components/settings/secret-field";
import { SettingsLoadGate } from "@/components/settings/settings-load-gate";
import { PinNotEnteredError, useSettingsPinRetry } from "@/components/settings/settings-pin-retry";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  useEmailSettings,
  useRemoveMailServer,
  useSaveEmailPerson,
  useSaveMailServer,
  useSendTestMail,
  type EmailPerson,
  type EmailPersonChange,
  type MailServerSettings,
} from "@/hooks/use-email-settings";
import { smtpPasswordRequired } from "@/lib/email/preferences";

/**
 * Settings → Notifications, the mail part: what the person this device
 * belongs to gets by mail, and the family's mail server. Push is per device;
 * these choices go with the person to every device of theirs.
 */
export function EmailNotificationsSection() {
  const t = useTranslations("settings.notifications");
  const query = useEmailSettings();
  const { data } = query;
  return (
    <>
      <div id="email-notifications" data-setting="email-notifications" className="mb-6">
        <h2 className="text-sm font-medium text-muted-foreground mb-3 px-1">{t("emailHeading")}</h2>
        <SettingsLoadGate queries={[query]}>
          {data && (data.person ? <PersonCard key={data.person.id} person={data.person} hasServer={data.smtp.configured} /> : <NoPersonCard />)}
        </SettingsLoadGate>
      </div>
      <div id="mail-server" data-setting="mail-server" className="mb-6">
        <h2 className="text-sm font-medium text-muted-foreground mb-3 px-1">{t("smtpHeading")}</h2>
        {data && <MailServerCard smtp={data.smtp} personAddress={data.person?.email ?? null} />}
      </div>
    </>
  );
}

/** What a refusal means, in words; a name this page doesn't know is a plain "didn't work". */
function useErrorText() {
  const t = useTranslations("settings.notifications");
  return (error: unknown, otherwise: string): string => {
    if (error instanceof PinNotEnteredError) return t("emailErrorPin");
    switch (error instanceof Error ? error.message : "") {
      case "pin_required": return t("emailErrorPin");
      case "demo": return t("emailErrorDemo");
      case "invalid_email": return t("emailErrorAddress");
      case "email_required":
      case "recipient_required": return t("emailErrorAddressMissing");
      case "device_has_no_person": return t("emailNoPerson");
      case "invalid_smtp_settings":
      case "smtp_invalid": return t("smtpErrorFields");
      case "smtp_password_required": return t("smtpErrorPasswordAgain");
      case "smtp_not_configured": return t("smtpErrorNotConfigured");
      case "smtp_unreachable": return t("smtpErrorUnreachable");
      case "smtp_timeout": return t("smtpErrorTimeout");
      case "smtp_certificate": return t("smtpErrorCertificate");
      case "smtp_no_encryption": return t("smtpErrorNoEncryption");
      case "smtp_login_refused": return t("smtpErrorLogin");
      case "smtp_sender_refused": return t("smtpErrorSender");
      case "smtp_recipient_refused": return t("smtpErrorRecipient");
      case "smtp_rejected": return t("smtpErrorRejected");
      case "smtp_not_understood": return t("smtpErrorNotUnderstood");
      default: return otherwise;
    }
  };
}

function ErrorLine({ id, children }: { id: string; children: string | null }) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className="flex items-start gap-2 text-sm text-destructive">
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </p>
  );
}

function NoPersonCard() {
  const t = useTranslations("settings.notifications");
  return (
    <Card className="flex flex-col gap-2 p-4">
      <p className="text-sm font-medium">{t("emailNoPerson")}</p>
      <p className="text-sm text-muted-foreground">{t("emailNoPersonHint")}</p>
      <Button asChild variant="outline" className="self-start">
        <Link href="/settings/devices">{t("emailNoPersonLink")}</Link>
      </Button>
    </Card>
  );
}

/** One person's address and choices. A switch saves at once, as on the rest of the page; the address has its button. */
function PersonCard({ person, hasServer }: { person: EmailPerson; hasServer: boolean }) {
  const t = useTranslations("settings.notifications");
  const errorText = useErrorText();
  const save = useSaveEmailPerson();
  const [justSaved, flashSaved] = useSavedFlash();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const address = draft ?? person.email ?? "";
  const changed = address.trim() !== (person.email ?? "");
  // What is on its way shows at once; refused, the switch goes back by itself.
  const shown = { ...person, ...(save.isPending ? save.variables : null) };
  const on = shown.email_notifications_enabled;

  const change = (value: EmailPersonChange, done?: () => void) => {
    setError(null);
    save.mutate(value, {
      onSuccess: () => {
        if ("email" in value) setDraft(null);
        done?.();
      },
      onError: (err) => setError(errorText(err, t("saveFailed"))),
    });
  };
  // An address still being typed goes along: switching on without one is refused.
  const setEnabled = (enabled: boolean) =>
    change(enabled && changed ? { email: address, email_notifications_enabled: true } : { email_notifications_enabled: enabled });

  const kinds = [
    { column: "email_shopping_collaborative", label: t("emailShoppingLabel"), icon: ShoppingCart },
    { column: "email_todo_collaborative", label: t("emailTodoLabel"), icon: ListTodo },
    { column: "email_todo_reminders", label: t("emailTodoReminderLabel"), icon: Bell },
    { column: "email_calendar_reminders", label: t("emailCalendarLabel"), icon: CalendarClock },
    { column: "email_birthday_reminders", label: t("emailBirthdayLabel"), icon: Cake },
    { column: "email_meal_prep_reminders", label: t("emailMealPrepLabel"), icon: ChefHat },
    { column: "email_reward_requests", label: t("emailRewardsLabel"), icon: Gift },
  ] as const;

  return (
    <Card className="flex flex-col gap-4 p-4" data-testid="email-person">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Mail className="size-5 shrink-0 text-primary" aria-hidden="true" />
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <Label htmlFor="email-notifications-enabled" className="font-medium">{t("emailEnabledLabel", { name: person.name })}</Label>
            <p id="email-notifications-hint" className="text-xs text-muted-foreground">{t("emailDescription")}</p>
          </div>
        </div>
        <Switch
          id="email-notifications-enabled"
          className="hit-44"
          aria-describedby="email-notifications-hint"
          checked={on}
          onCheckedChange={setEnabled}
          disabled={save.isPending}
        />
      </div>

      <form
        noValidate
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (changed && !save.isPending) change({ email: address }, flashSaved);
        }}
      >
        <Label htmlFor="email-notifications-address">{t("emailAddressLabel")}</Label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="email-notifications-address"
            type="email"
            autoComplete="email"
            className="h-11 min-w-0 flex-[1_1_14rem]"
            value={address}
            onChange={(event) => setDraft(event.target.value)}
            aria-describedby={error ? "email-person-error" : undefined}
          />
          <SaveButton type="submit" saving={save.isPending && "email" in (save.variables ?? {})} saved={justSaved} disabled={!changed || save.isPending}>
            {t("saveButton")}
          </SaveButton>
        </div>
      </form>
      <ErrorLine id="email-person-error">{error}</ErrorLine>

      {on && !hasServer && (
        <p className="flex items-start gap-2 text-sm text-warning-strong" data-testid="email-no-server">
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {t("emailNoServer")}
        </p>
      )}

      {on && (
        <div className="grid grid-cols-1 gap-x-8 border-t border-border/50 pt-2 sm:grid-cols-2" role="group" aria-label={t("emailHeading")}>
          {kinds.map(({ column, label, icon: Icon }) => (
            <div key={column} className="flex min-h-11 items-center justify-between gap-3">
              <Label htmlFor={column} className="flex min-h-11 min-w-0 flex-1 items-center gap-3">
                <Icon className="size-5 shrink-0 text-primary" aria-hidden="true" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
              </Label>
              <Switch
                id={column}
                className="hit-44"
                checked={shown[column]}
                onCheckedChange={(value) => change({ [column]: value })}
                disabled={save.isPending}
              />
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

type ServerDraft = { host: string; port: string; username: string; password: string; fromAddress: string; fromName: string };

/** The family's mail server. Everything that changes or uses it asks for the settings PIN. */
function MailServerCard({ smtp, personAddress }: { smtp: MailServerSettings; personAddress: string | null }) {
  const t = useTranslations("settings.notifications");
  const errorText = useErrorText();
  const { withSettingsPin, pinPrompt } = useSettingsPinRetry();
  const { refetch } = useEmailSettings();
  const save = useSaveMailServer();
  const remove = useRemoveMailServer();
  const test = useSendTestMail();
  const [justSaved, flashSaved] = useSavedFlash();
  const [edited, setEdited] = useState<Partial<ServerDraft>>({});
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  const draft: ServerDraft = {
    host: smtp.host, port: String(smtp.port), username: smtp.username, password: "", fromAddress: smtp.fromAddress, fromName: smtp.fromName, ...edited,
  };
  const port = Number(draft.port);
  const changed = Object.keys(edited).length > 0;
  const busy = save.isPending || remove.isPending || test.isPending;
  const needsPassword = smtpPasswordRequired(smtp.configured ? smtp : null, { ...draft, port });
  const testAddress = personAddress ?? smtp.fromAddress;

  const set = (field: keyof ServerDraft) => (value: string) => {
    setSentTo(null);
    setEdited((current) => ({ ...current, [field]: value }));
  };
  const attempt = async (action: () => Promise<unknown>, otherwise: string, done: () => void) => {
    setError(null);
    setSentTo(null);
    try {
      await withSettingsPin(action);
      done();
    } catch (err) {
      setError(errorText(err, otherwise));
    }
  };

  const onSave = () =>
    attempt(() => save.mutateAsync({ ...draft, port }), t("saveFailed"), () => {
      setEdited({});
      flashSaved();
    });
  const onRemove = () => attempt(() => remove.mutateAsync(), t("smtpRemoveFailed"), () => setEdited({}));
  const onTest = () => attempt(() => test.mutateAsync(testAddress), t("smtpTestFailed"), () => {
      setSentTo(testAddress);
      announce(t("smtpTestSent", { address: testAddress }));
    });
  const onUnlock = () =>
    attempt(async () => {
      const { data, error: failed } = await refetch();
      if (failed) throw failed;
      if (data?.smtp.locked) throw new Error("pin_required");
    }, t("loadFailed"), () => undefined);

  const textField = (field: "host" | "username" | "fromAddress" | "fromName", label: string, more?: ComponentProps<typeof Input>) => (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={`smtp-${field}`}>{label}</Label>
      <Input id={`smtp-${field}`} className="h-11" autoComplete="off" spellCheck={false} autoCapitalize="none" value={draft[field]} onChange={(event) => set(field)(event.target.value)} {...more} />
    </div>
  );

  return (
    <Card className="flex flex-col gap-4 p-4" data-testid="mail-server-card">
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 text-sm text-muted-foreground">{t("smtpDescription")}</p>
        <Badge variant={smtp.configured ? "success" : "neutral"} className="shrink-0" data-testid="mail-server-status">
          {smtp.configured ? t("smtpStatusOn") : t("smtpStatusOff")}
        </Badge>
      </div>

      {smtp.locked ? (
        <Button variant="outline" className="self-start" onClick={onUnlock}>{t("smtpUnlock")}</Button>
      ) : (
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (changed && !busy) void onSave();
          }}
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {textField("host", t("smtpHostLabel"), { inputMode: "url", placeholder: "smtp.example.com" })}
            <div className="flex min-w-0 flex-col gap-2">
              <Label htmlFor="smtp-port">{t("smtpPortLabel")}</Label>
              <Input id="smtp-port" type="number" inputMode="numeric" min={1} max={65535} step={1} className="h-11" aria-describedby="smtp-port-hint" value={draft.port} onChange={(event) => set("port")(event.target.value)} />
              <p id="smtp-port-hint" className="text-xs text-muted-foreground">{t("smtpPortHint")}</p>
            </div>
            {textField("username", t("smtpUsernameLabel"))}
            <SecretField
              id="smtp-password"
              label={t("smtpPasswordLabel")}
              value={draft.password}
              onChange={set("password")}
              hint={!smtp.configured ? undefined : needsPassword ? t("smtpPasswordAgain") : t("smtpPasswordKept")}
              showLabel={t("smtpPasswordShow")}
              hideLabel={t("smtpPasswordHide")}
              autoComplete="new-password"
              inputClassName="h-11"
            />
            {textField("fromAddress", t("smtpFromAddressLabel"), { type: "email" })}
            {textField("fromName", t("smtpFromNameLabel"), { spellCheck: undefined, autoCapitalize: undefined })}
          </div>

          <ErrorLine id="mail-server-error">{error}</ErrorLine>
          {sentTo && (
            <p className="flex items-start gap-2 text-sm text-success-strong" data-testid="test-mail-sent">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{t("smtpTestSent", { address: sentTo })}</span>
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <SaveButton type="submit" saving={save.isPending} saved={justSaved} disabled={!changed || busy}>{t("smtpSaveLabel")}</SaveButton>
            {smtp.configured && (
              <>
                {/* What is tested is what is stored, so not while something typed waits to be saved. */}
                <Button type="button" variant="outline" onClick={onTest} disabled={busy || changed}>
                  <BusyIcon busy={test.isPending} icon={Send} className="size-4" />
                  {t("smtpTestLabel")}
                </Button>
                <Button type="button" variant="ghost" onClick={() => setConfirmRemove(true)} disabled={busy}>
                  <BusyIcon busy={remove.isPending} icon={Trash2} className="size-4" />
                  {t("smtpRemoveLabel")}
                </Button>
              </>
            )}
          </div>
        </form>
      )}
      {smtp.locked && <ErrorLine id="mail-server-locked-error">{error}</ErrorLine>}

      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t("smtpRemoveTitle")}
        description={t("smtpRemoveDescription")}
        confirmLabel={t("smtpRemoveConfirm")}
        destructive
        onConfirm={() => void onRemove()}
      />
      {pinPrompt}
    </Card>
  );
}
