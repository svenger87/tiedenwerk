
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/db/server";
import { requireSession } from "@/lib/require-session";
import { requireSettingsUnlock } from "@/lib/settings-pin";
import { requestIsSecure } from "@/lib/session-cookie";
import { getStoredSecrets, upsertSecrets, deleteSecrets } from "@/lib/integration-secrets";
import { EMAIL_PREFERENCE_COLUMNS, smtpPasswordRequired } from "@/lib/email/preferences";
import { sendSmtpEmail, type SmtpConfig } from "@/lib/email/smtp";

export const dynamic = "force-dynamic";
const KEY = "smtp_mail";
const email = z.string().trim().email().max(254);
const smtpInput = z.object({
  host: z.string().trim().min(1).max(253).regex(/^[^\s\r\n]+$/),
  port: z.coerce.number().int().min(1).max(65535),
  username: z.string().trim().min(1).max(254),
  password: z.string().max(1024).optional().default(""),
  fromAddress: email,
  fromName: z.string().trim().max(120).optional().default("Tiedenwerk"),
});
const personInput = z.object({
  email: email.or(z.literal("")).nullable().optional(),
  email_notifications_enabled: z.boolean().optional(),
  ...Object.fromEntries(EMAIL_PREFERENCE_COLUMNS.map(column => [column, z.boolean().optional()])),
});

async function currentPerson(
  db: ReturnType<typeof createAdminClient>,
  familyId: string,
  deviceId: string | null
) {
  const { data: device, error: deviceError } = await db
    .from("devices")
    .select("person_id")
    .eq("id", deviceId ?? "")
    .eq("family_id", familyId)
    .maybeSingle();

  if (deviceError) throw deviceError;
  if (!device?.person_id) return null;

  const { data: person, error } = await db
    .from("people")
    .select("*")
    .eq("id", device.person_id)
    .eq("family_id", familyId)
    .maybeSingle();

  if (error) throw error;
  return person;
}

function publicSmtp(value: unknown) {
  const v = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    configured: Boolean(v.host && v.username && v.password && v.fromAddress),
    host: typeof v.host === "string" ? v.host : "",
    port: Number(v.port) || 587,
    username: typeof v.username === "string" ? v.username : "",
    fromAddress: typeof v.fromAddress === "string" ? v.fromAddress : "",
    fromName: typeof v.fromName === "string" ? v.fromName : "Tiedenwerk",
    passwordConfigured: Boolean(v.password),
  };
}

export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  try {
    const db = createAdminClient();
    const [person, smtp] = await Promise.all([
      currentPerson(db, auth.session.familyId, auth.session.deviceId),
      getStoredSecrets(auth.session.familyId, KEY),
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
  const body = await request.json().catch(() => null) as { person?: unknown; smtp?: unknown } | null;
  if (!body || typeof body !== "object") return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const db = createAdminClient();
  if (body.person !== undefined) {
    const parsed = personInput.safeParse(body.person);
    if (!parsed.success) return NextResponse.json({ error: "invalid_person_settings" }, { status: 400 });
    const person = await currentPerson(db, auth.session.familyId, auth.session.deviceId);
    if (!person) return NextResponse.json({ error: "device_has_no_person" }, { status: 409 });
    const update = {
  ...parsed.data,
  ...(parsed.data.email !== undefined
    ? { email: parsed.data.email?.trim().toLowerCase() || null }
    : {}),
};
    const { error } = await db.from("people").update(update).eq("id", person.id).eq("family_id", auth.session.familyId);
    if (error) return NextResponse.json({ error: "person_save_failed" }, { status: 500 });
  }
  if (body.smtp !== undefined) {
    if (!requestIsSecure(request)) return NextResponse.json({ error: "https_required" }, { status: 400 });
    const locked = await requireSettingsUnlock(auth.session);
    if (locked) return locked;
    const parsed = smtpInput.safeParse(body.smtp);
    if (!parsed.success) return NextResponse.json({ error: "invalid_smtp_settings" }, { status: 400 });
    const next = parsed.data;
    const previous = await getStoredSecrets(auth.session.familyId, KEY) as Partial<SmtpConfig> | null;
    const password = next.password || (smtpPasswordRequired(previous, next) ? "" : previous?.password || "");
    if (!password) return NextResponse.json({ error: "smtp_password_required" }, { status: 400 });
    await upsertSecrets(auth.session.familyId, KEY, {
      host: next.host, port: next.port, username: next.username, password,
      fromAddress: next.fromAddress.trim().toLowerCase(), fromName: next.fromName,
    });
  }
  return GET(request);
}

export async function DELETE(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!requestIsSecure(request)) return NextResponse.json({ error: "https_required" }, { status: 400 });
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;
  await deleteSecrets(auth.session.familyId, KEY);
  return NextResponse.json({ removed: true });
}

export async function POST(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;
  const body = await request.json().catch(() => null) as { to?: unknown } | null;
  const recipient = typeof body?.to === "string" ? body.to.trim().toLowerCase() : "";
  if (!z.string().email().safeParse(recipient).success) return NextResponse.json({ error: "recipient_required" }, { status: 400 });
  const config = await getStoredSecrets(auth.session.familyId, KEY) as unknown as SmtpConfig | null;
  if (!config) return NextResponse.json({ error: "smtp_not_configured" }, { status: 409 });
  try {
    await sendSmtpEmail(config, recipient, "Tiedenwerk – Test-E-Mail", "Der E-Mail-Versand von Tiedenwerk funktioniert.\n\nDiese Nachricht wurde über die SMTP-Konfiguration deiner Familie versendet.");
    return NextResponse.json({ sent: true });
  } catch (error) {
    console.error("[email-settings] Test mail failed", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ error: "smtp_test_failed" }, { status: 502 });
  }
}
