import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/db/server";
import { errorText } from "@/lib/api-error";
import { requestServerLocale } from "@/lib/family-locale";
import { getTranslator } from "@/lib/notifications/messages";
import { isDemoMode } from "@/lib/demo-news";
import { requireSession } from "@/lib/require-session";
import { familyHasPin, requireSettingsUnlock, settingsUnlocked } from "@/lib/settings-pin";
import type { SessionContext } from "@/lib/session";
import { getStoredSecrets, upsertSecrets, deleteSecrets } from "@/lib/integration-secrets";
import { SMTP_KEY, smtpConfigOf } from "@/lib/email/config";
import { EMAIL_PREFERENCE_COLUMNS, NO_EMAIL_SETTINGS, isMailAddress, smtpPasswordRequired, type EmailPreferenceColumn } from "@/lib/email/preferences";
import { SmtpError, sendSmtpEmail, type SmtpConfig } from "@/lib/email/smtp";

/**
 * Settings → Notifications → Email: the address and choices of the person
 * this device belongs to, and the family's mail server.
 *
 * Every error is a name in `error`, for the page to say in the family's
 * language; nothing the mail server said and no password is ever in one.
 */
export const dynamic = "force-dynamic";

const email = z.string().trim().toLowerCase().max(254).refine(isMailAddress);
const smtpInput = z.object({
  host: z.string().trim().min(1).max(253).regex(/^[^\s/@]+$/),
  port: z.coerce.number().int().min(1).max(65535),
  username: z.string().trim().min(1).max(254),
  password: z.string().max(1024).optional().default(""),
  fromAddress: email,
  fromName: z.string().trim().max(120).optional().default("Tiedenwerk"),
});
const choice = z.boolean().optional();
const personInput = z.object({
  email: z.union([email, z.literal("").transform(() => null), z.null()]).optional(),
  email_notifications_enabled: choice,
  email_shopping_collaborative: choice,
  email_todo_collaborative: choice,
  email_todo_reminders: choice,
  email_calendar_reminders: choice,
  email_birthday_reminders: choice,
  email_meal_prep_reminders: choice,
  email_reward_requests: choice,
} satisfies Record<"email" | "email_notifications_enabled" | EmailPreferenceColumn, z.ZodType>);

type Db = ReturnType<typeof createAdminClient>;

const refuse = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

/** The person this device belongs to, with their mail settings; null when it belongs to nobody. */
async function currentPerson(db: Db, session: SessionContext) {
  const { data: device, error: deviceError } = await db
    .from("devices").select("person_id")
    .eq("id", session.deviceId ?? "").eq("family_id", session.familyId).maybeSingle();
  if (deviceError) throw deviceError;
  if (!device?.person_id) return null;

  const [person, settings] = await Promise.all([
    db.from("people").select("id, name").eq("id", device.person_id).eq("family_id", session.familyId).is("deleted_at", null).maybeSingle(),
    db.from("person_email_settings").select(`email, email_notifications_enabled, ${EMAIL_PREFERENCE_COLUMNS.join(", ")}` as "*")
      .eq("person_id", device.person_id).eq("family_id", session.familyId).maybeSingle(),
  ]);
  const failed = person.error ?? settings.error;
  if (failed) throw failed;
  return person.data && { id: person.data.id, name: person.data.name, ...(settings.data ?? NO_EMAIL_SETTINGS) };
}

/** What the page shows of the mail server. Where and as whom it signs in only once Settings is unlocked; the password never. */
function publicSmtp(value: unknown, unlocked: boolean) {
  const config = smtpConfigOf(value);
  const shown = unlocked ? config : null;
  return {
    configured: config !== null,
    locked: !unlocked,
    host: shown?.host ?? "",
    port: shown?.port ?? 587,
    username: shown?.username ?? "",
    fromAddress: shown?.fromAddress ?? "",
    fromName: shown?.fromName ?? "Tiedenwerk",
    passwordConfigured: config !== null,
  };
}

async function settingsAnswer(db: Db, session: SessionContext): Promise<NextResponse> {
  const [person, smtp, hasPin] = await Promise.all([
    currentPerson(db, session),
    getStoredSecrets(session.familyId, SMTP_KEY),
    familyHasPin(session.familyId),
  ]);
  return NextResponse.json(
    { person, smtp: publicSmtp(smtp, settingsUnlocked(session, hasPin, new Date())) },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  try {
    return await settingsAnswer(createAdminClient(), auth.session);
  } catch (error) {
    console.error("[email-settings] Read failed:", errorText(error));
    return refuse("read_failed", 500);
  }
}

/** Checks everything that was sent before anything is saved. */
export async function PUT(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  const { session } = auth;
  const body = await request.json().catch(() => null) as { person?: unknown; smtp?: unknown } | null;
  if (!body || typeof body !== "object" || (body.person === undefined && body.smtp === undefined)) return refuse("invalid_body", 400);

  if (body.smtp !== undefined) {
    if (isDemoMode()) return refuse("demo", 403);
    const locked = await requireSettingsUnlock(session);
    if (locked) return locked;
  }
  const person = body.person === undefined ? null : personInput.safeParse(body.person);
  if (person && !person.success) {
    return refuse(person.error.issues.some((issue) => issue.path[0] === "email") ? "invalid_email" : "invalid_person_settings", 400);
  }
  const smtp = body.smtp === undefined ? null : smtpInput.safeParse(body.smtp);
  if (smtp && !smtp.success) return refuse("invalid_smtp_settings", 400);

  const db = createAdminClient();
  try {
    let owner: Awaited<ReturnType<typeof currentPerson>> = null;
    if (person) {
      owner = await currentPerson(db, session);
      if (!owner) return refuse("device_has_no_person", 409);
      const next = { ...owner, ...person.data };
      if (next.email_notifications_enabled && !next.email) return refuse("email_required", 400);
    }
    let server: SmtpConfig | null = null;
    if (smtp) {
      const previous = smtpConfigOf(await getStoredSecrets(session.familyId, SMTP_KEY));
      // A stored password goes only where it was meant for.
      const password = smtp.data.password || (smtpPasswordRequired(previous, smtp.data) ? "" : previous?.password ?? "");
      if (!password) return refuse("smtp_password_required", 400);
      server = { ...smtp.data, password };
    }

    if (person && owner) {
      const { error } = await db.from("person_email_settings").upsert(
        { ...person.data, person_id: owner.id, family_id: session.familyId, updated_at: new Date().toISOString() },
        { onConflict: "person_id" },
      );
      if (error) throw error;
    }
    if (server) await upsertSecrets(session.familyId, SMTP_KEY, { ...server });
    return await settingsAnswer(db, session);
  } catch (error) {
    console.error("[email-settings] Save failed:", errorText(error));
    return refuse("save_failed", 500);
  }
}

/** Takes the mail server away. What still waits to be mailed is dropped by the next run (lib/email/deliver.ts). */
export async function DELETE(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;
  try {
    await deleteSecrets(auth.session.familyId, SMTP_KEY);
    return await settingsAnswer(createAdminClient(), auth.session);
  } catch (error) {
    console.error("[email-settings] Remove failed:", errorText(error));
    return refuse("save_failed", 500);
  }
}

/** Sends a test mail through the saved mail server, and says why it did not go out. */
export async function POST(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  // Anybody can open the public demo: it neither sends mail nor tells what answers at an address.
  if (isDemoMode()) return refuse("demo", 403);
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;
  const body = await request.json().catch(() => null) as { to?: unknown } | null;
  const recipient = email.safeParse(body?.to);
  if (!recipient.success) return refuse("recipient_required", 400);
  try {
    const config = smtpConfigOf(await getStoredSecrets(auth.session.familyId, SMTP_KEY));
    if (!config) return refuse("smtp_not_configured", 409);
    const t = getTranslator(await requestServerLocale(request, auth.session.familyId), "mail");
    await sendSmtpEmail(config, {
      to: recipient.data, subject: t("testTitle"), body: `${t("testBody")}\n`, messageId: crypto.randomUUID(),
    }, { timeoutMs: 25_000 });
    return NextResponse.json({ sent: true });
  } catch (error) {
    console.error("[email-settings] Test mail failed:", errorText(error));
    return error instanceof SmtpError ? refuse(error.code, 502) : refuse("smtp_test_failed", 500);
  }
}
