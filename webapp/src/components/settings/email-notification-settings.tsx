"use client";

import { useCallback, useEffect, useState } from "react";
import { Mail, Send, Loader2, CheckCircle2, AlertCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";

type PersonSettings = {
  id: string; name: string; email: string | null; email_notifications_enabled: boolean;
  email_shopping_collaborative: boolean; email_todo_collaborative: boolean; email_todo_reminders: boolean;
  email_calendar_reminders: boolean; email_birthday_reminders: boolean; email_meal_prep_reminders: boolean;
  email_reward_requests: boolean;
};
type SmtpSettings = { configured: boolean; host: string; port: number; username: string; fromAddress: string; fromName: string; secure: boolean; passwordConfigured: boolean };
const EMPTY_SMTP: SmtpSettings = { configured: false, host: "", port: 587, username: "", fromAddress: "", fromName: "Tiedenwerk", secure: false, passwordConfigured: false };
type EmailCategoryKey = "email_shopping_collaborative" | "email_todo_collaborative" | "email_todo_reminders" | "email_calendar_reminders" | "email_birthday_reminders" | "email_meal_prep_reminders" | "email_reward_requests";
type CategoryLabelKey = "emailShopping" | "emailTodo" | "emailTodoReminders" | "emailCalendar" | "emailBirthdays" | "emailMealPrep" | "emailRewards";
const CATEGORIES: Array<{ key: EmailCategoryKey; labelKey: CategoryLabelKey }> = [
  { key: "email_shopping_collaborative", labelKey: "emailShopping" },
  { key: "email_todo_collaborative", labelKey: "emailTodo" },
  { key: "email_todo_reminders", labelKey: "emailTodoReminders" },
  { key: "email_calendar_reminders", labelKey: "emailCalendar" },
  { key: "email_birthday_reminders", labelKey: "emailBirthdays" },
  { key: "email_meal_prep_reminders", labelKey: "emailMealPrep" },
  { key: "email_reward_requests", labelKey: "emailRewards" },
];

export function EmailNotificationSettings() {
  const t = useTranslations("settings.notifications");
  const [person, setPerson] = useState<PersonSettings | null>(null);
  const [smtp, setSmtp] = useState<SmtpSettings>(EMPTY_SMTP);
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = useCallback(async () => {
    const response = await fetch("/api/notifications/email-settings", { cache: "no-store" });
    if (!response.ok) throw new Error(t("emailLoadFailed"));
    const data = await response.json();
    setPerson(data.person);
    setSmtp({ ...EMPTY_SMTP, ...(data.smtp ?? {}) });
  }, [t]);
  useEffect(() => { refresh().catch((e) => setResult({ ok: false, text: e.message })).finally(() => setLoading(false)); }, [refresh]);

  const hasSmtpInput = smtp.configured || Boolean(smtp.host && smtp.username && smtp.fromAddress && (password || smtp.passwordConfigured));

  const save = async () => {
    if (!person && !hasSmtpInput) return;
    setSaving(true); setResult(null);
    try {
      const response = await fetch("/api/notifications/email-settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(person ? { person } : {}),
          ...(hasSmtpInput ? { smtp: { host: smtp.host, port: Number(smtp.port), username: smtp.username, password, fromAddress: smtp.fromAddress, fromName: smtp.fromName, secure: Number(smtp.port) === 465 } } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error === "https_required" ? t("smtpHttpsRequired") : data.detail || data.error || t("emailSaveFailed"));
      setPerson(data.person); setSmtp({ ...EMPTY_SMTP, ...(data.smtp ?? {}) }); setPassword("");
      setResult({ ok: true, text: t("emailSaveSuccess") });
    } catch (e) { setResult({ ok: false, text: e instanceof Error ? e.message : t("emailSaveFailed") }); }
    finally { setSaving(false); }
  };

  const test = async () => {
    setTesting(true); setResult(null);
    try {
      const response = await fetch("/api/notifications/email-settings", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "test" }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.error || t("emailTestFailed"));
      setResult({ ok: true, text: t("emailTestSuccess") });
    } catch (e) { setResult({ ok: false, text: e instanceof Error ? e.message : t("emailTestFailed") }); }
    finally { setTesting(false); }
  };

  if (loading) return <Card className="p-4 mb-6"><div className="text-sm text-muted-foreground">{t("emailLoading")}</div></Card>;

  return (
    <Card className="p-4 mb-6" id="email-reminders">
      <div className="flex items-center gap-3 mb-4">
        <Mail className="size-5 text-primary" />
        <div><h2 className="font-medium">{t("emailHeading")}</h2><p className="text-xs text-muted-foreground">{t("emailDescription")}</p></div>
      </div>
      {!person ? <p className="text-sm text-muted-foreground mb-4">{t("emailNoPerson")}</p> : <>
        <div className="space-y-3 mb-5">
          <div><Label htmlFor="member-email">{t("emailRecipient")}</Label><Input id="member-email" type="email" value={person.email ?? ""} onChange={(e) => setPerson({ ...person, email: e.target.value })} placeholder="name@example.com" /></div>
          <div className="flex items-center justify-between gap-3"><div><Label>{t("emailEnabled")}</Label><p className="text-xs text-muted-foreground">{t("emailEnabledDescription")}</p></div><Switch checked={person.email_notifications_enabled} onCheckedChange={(checked) => setPerson({ ...person, email_notifications_enabled: checked })} /></div>
          <div className="border-t pt-3 space-y-3">
            <p className="text-sm font-medium">{t("emailCategories")}</p>
            {CATEGORIES.map(({ key, labelKey }) => <div key={key} className="flex items-center justify-between gap-3"><Label className="text-sm font-normal">{t(labelKey)}</Label><Switch checked={Boolean(person[key])} onCheckedChange={(checked) => setPerson({ ...person, [key]: checked })} disabled={!person.email_notifications_enabled} /></div>)}
          </div>
        </div>
      </>}
      <div className="border-t pt-4 space-y-3">
        <div><h3 className="font-medium text-sm">{t("smtpHeading")}</h3><p className="text-xs text-muted-foreground">{t("smtpDescription")}</p></div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><Label htmlFor="smtp-host">{t("smtpHost")}</Label><Input id="smtp-host" value={smtp.host} onChange={(e) => setSmtp({ ...smtp, host: e.target.value })} placeholder="smtp.example.com" /></div>
          <div><Label htmlFor="smtp-port">{t("smtpPort")}</Label><Input id="smtp-port" type="number" value={smtp.port} onChange={(e) => setSmtp({ ...smtp, port: Number(e.target.value) })} /></div>
          <div><Label htmlFor="smtp-user">{t("smtpUsername")}</Label><Input id="smtp-user" value={smtp.username} onChange={(e) => setSmtp({ ...smtp, username: e.target.value })} /></div>
          <div><Label htmlFor="smtp-password">{t("smtpPassword")}</Label><Input id="smtp-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={smtp.passwordConfigured ? t("smtpPasswordStored") : ""} /></div>
          <div><Label htmlFor="smtp-from">{t("smtpFromAddress")}</Label><Input id="smtp-from" type="email" value={smtp.fromAddress} onChange={(e) => setSmtp({ ...smtp, fromAddress: e.target.value })} /></div>
          <div><Label htmlFor="smtp-name">{t("smtpFromName")}</Label><Input id="smtp-name" value={smtp.fromName} onChange={(e) => setSmtp({ ...smtp, fromName: e.target.value })} /></div>
        </div>
        <p className="text-xs text-muted-foreground">{t("smtpSecureDescription")}</p>
        <p className="text-xs text-muted-foreground">{smtp.configured ? t("smtpConfigured") : t("smtpNotConfigured")}</p>
      </div>
      <div className="flex flex-wrap gap-2 mt-4">
        <Button onClick={save} disabled={saving || (!person && !hasSmtpInput)}>{saving && <Loader2 className="size-4 mr-2 animate-spin" />}{t("emailSaveButton")}</Button>
        <Button variant="outline" onClick={test} disabled={testing || !smtp.configured || !person?.email}>{testing ? <Loader2 className="size-4 mr-2 animate-spin" /> : <Send className="size-4 mr-2" />}{t("emailTestButton")}</Button>
      </div>
      {result && <p className={`text-sm mt-3 flex items-center gap-2 ${result.ok ? "text-success" : "text-destructive"}`}>{result.ok ? <CheckCircle2 className="size-4" /> : <AlertCircle className="size-4" />}{result.text}</p>}
    </Card>
  );
}
