import { NextRequest, NextResponse } from "next/server";
import { isFeaturePluginEnabled } from "@/lib/feature-plugin-server";
import { createAdminClient } from "@/lib/db/server";
import { requireSession } from "@/lib/require-session";
import { requireSettingsUnlock } from "@/lib/settings-pin";
import { requestIsSecure } from "@/lib/session-cookie";
import { getStoredSecrets } from "@/lib/integration-secrets";
import { sendSmtpEmail, type SmtpConfig } from "@/lib/email-sender";

export const dynamic = "force-dynamic";
const SMTP_KEY = "smtp_mail";
const EMAIL_FIELDS = [
  "email_shopping_collaborative", "email_todo_collaborative", "email_todo_reminders",
  "email_calendar_reminders", "email_birthday_reminders", "email_meal_prep_reminders",
  "email_reward_requests",
] as const;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function currentPerson(db: any, familyId: string, deviceId: string | null) {
  if (!deviceId) return null;
  const { data: device } = await db.from("devices").select("person_id").eq("id", deviceId).eq("family_id", familyId).maybeSingle();
  if (!device?.person_id) return null;
  const { data: person } = await db.from("people")
    .select(`id,name,email,email_notifications_enabled,${EMAIL_FIELDS.join(",")}`)
    .eq("id", device.person_id).eq("family_id", familyId).is("deleted_at", null).maybeSingle();
  return person ?? null;
}

function publicSmtp(value: any) {
  if (!value) return { configured: false, host: "", port: 587, username: "", fromAddress: "", fromName: "", secure: false, passwordConfigured: false };
  return {
    configured: Boolean(value.host && value.username && value.password && value.fromAddress),
    host: value.host ?? "", port: Number(value.port) || 587, username: value.username ?? "",
    fromAddress: value.fromAddress ?? "", fromName: value.fromName ?? "", secure: Boolean(value.secure),
    passwordConfigured: Boolean(value.password),
  };
}

export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "email-notifications"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const db = createAdminClient() as any;
  try {
    const [person, smtp] = await Promise.all([
      currentPerson(db, auth.session.familyId, auth.session.deviceId),
      getStoredSecrets(auth.session.familyId, SMTP_KEY),
    ]);
    return NextResponse.json({ person, smtp: publicSmtp(smtp) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[email-settings] Read failed", error);
    return NextResponse.json({ error: "read_failed" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "email-notifications"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const body = await request.json().catch(() => null) as any;
  if (!body || typeof body !== "object") return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const db = createAdminClient() as any;
  const person = body.person && typeof body.person === "object"
    ? await currentPerson(db, auth.session.familyId, auth.session.deviceId) : null;
  if (body.person && !person) return NextResponse.json({ error: "device_has_no_person" }, { status: 409 });

  if (body.person && typeof body.person === "object" && person) {
    const email = typeof body.person.email === "string" ? body.person.email.trim().toLowerCase() : "";
    if (email && !EMAIL_RE.test(email)) return NextResponse.json({ error: "invalid_email" }, { status: 400 });
    const update: Record<string, unknown> = { email: email || null };
    if (typeof body.person.email_notifications_enabled === "boolean") update.email_notifications_enabled = body.person.email_notifications_enabled;
    for (const field of EMAIL_FIELDS) if (typeof body.person[field] === "boolean") update[field] = body.person[field];
    const { error } = await db.from("people").update(update).eq("id", person.id).eq("family_id", auth.session.familyId);
    if (error) {
      console.error("[email-settings] Person update failed", error);
      return NextResponse.json({ error: "person_save_failed" }, { status: 500 });
    }
  }

  if (body.smtp && typeof body.smtp === "object") {
    if (!requestIsSecure(request)) return NextResponse.json({ error: "https_required" }, { status: 400 });
    const locked = await requireSettingsUnlock(auth.session);
    if (locked) return locked;
    const current = await getStoredSecrets(auth.session.familyId, SMTP_KEY) as any;
    if (body.smtp.remove === true) {
      const { error } = await db.from("integration_secrets").delete().eq("family_id", auth.session.familyId).eq("key", SMTP_KEY);
      if (error) return NextResponse.json({ error: "smtp_remove_failed" }, { status: 500 });
    } else {
      const host = String(body.smtp.host ?? "").trim();
      const port = Number(body.smtp.port ?? 587);
      const username = String(body.smtp.username ?? "").trim();
      const fromAddress = String(body.smtp.fromAddress ?? "").trim().toLowerCase();
      const fromName = String(body.smtp.fromName ?? "Tiedenwerk").trim();
      const password = typeof body.smtp.password === "string" && body.smtp.password.length > 0 ? body.smtp.password : current?.password;
      const secure = port === 465;
      if (!host || host.length > 253 || /[\s\r\n]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !username || username.length > 254 || !EMAIL_RE.test(fromAddress) || !password) {
        return NextResponse.json({ error: "invalid_smtp_settings" }, { status: 400 });
      }
      const value = { host, port, username, password, fromAddress, fromName, secure };
      const { error } = await db.from("integration_secrets").upsert({
        family_id: auth.session.familyId, key: SMTP_KEY, value, updated_at: new Date().toISOString(),
      }, { onConflict: "family_id,key" });
      if (error) {
        console.error("[email-settings] SMTP save failed", error);
        return NextResponse.json({ error: "smtp_save_failed" }, { status: 500 });
      }
    }
  }

  return GET(request);
}

export async function POST(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "email-notifications"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;
  const body = await request.json().catch(() => null) as any;
  if (body?.action !== "test") return NextResponse.json({ error: "unknown_action" }, { status: 400 });
  const db = createAdminClient() as any;
  const person = await currentPerson(db, auth.session.familyId, auth.session.deviceId);
  const recipient = typeof body.to === "string" ? body.to.trim().toLowerCase() : person?.email;
  if (!recipient || !EMAIL_RE.test(recipient)) return NextResponse.json({ error: "recipient_required" }, { status: 400 });
  const config = await getStoredSecrets(auth.session.familyId, SMTP_KEY) as unknown as SmtpConfig | null;
  if (!config) return NextResponse.json({ error: "smtp_not_configured" }, { status: 400 });
  try {
    await sendSmtpEmail(config, recipient, "Tiedenwerk – Test-E-Mail", "Der E-Mail-Versand von Tiedenwerk funktioniert.\n\nDiese Nachricht wurde über die SMTP-Konfiguration deiner Familie versendet.");
    return NextResponse.json({ sent: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "smtp_send_failed";
    console.error("[email-settings] Test mail failed", message);
    return NextResponse.json({ error: "smtp_test_failed", detail: message.slice(0, 240) }, { status: 502 });
  }
}
