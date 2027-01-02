import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/require-session";
import { requireSettingsUnlock } from "@/lib/settings-pin";
import { requestIsSecure } from "@/lib/session-cookie";
import { createAdminClient } from "@/lib/db/server";
import { getStoredSecrets } from "@/lib/integration-secrets";

export const dynamic = "force-dynamic";
const SECRET_KEY = "cloudflare_ai_recipe_images";
const MODEL = "@cf/black-forest-labs/flux-1-schnell";
type CloudflareConfig = { accountId: string; apiToken: string };

async function getConfig(familyId: string): Promise<CloudflareConfig | null> {
  const value = await getStoredSecrets(familyId, SECRET_KEY) as any;
  if (typeof value?.accountId !== "string" || typeof value?.apiToken !== "string") return null;
  return { accountId: value.accountId, apiToken: value.apiToken };
}

export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  try {
    const config = await getConfig(auth.session.familyId);
    return NextResponse.json({
      configured: Boolean(config),
      accountId: config?.accountId ?? "",
      tokenConfigured: Boolean(config?.apiToken),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "read_failed" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!requestIsSecure(request)) return NextResponse.json({ error: "https_required" }, { status: 400 });
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;
  const body = await request.json().catch(() => null) as any;
  const accountId = typeof body?.accountId === "string" ? body.accountId.trim() : "";
  const apiToken = typeof body?.apiToken === "string" ? body.apiToken.trim() : "";
  if (!/^[a-f0-9]{32}$/i.test(accountId)) return NextResponse.json({ error: "invalid_account_id" }, { status: 400 });
  try {
    const current = await getConfig(auth.session.familyId);
    const token = apiToken || current?.apiToken || "";
    if (token.length < 20 || token.length > 512 || /\s/.test(token)) return NextResponse.json({ error: "invalid_api_token" }, { status: 400 });
    const { error } = await (createAdminClient() as any).from("integration_secrets").upsert({
      family_id: auth.session.familyId,
      key: SECRET_KEY,
      value: { accountId, apiToken: token },
      updated_at: new Date().toISOString(),
    }, { onConflict: "family_id,key" });
    if (error) throw error;
    return NextResponse.json({ configured: true, accountId, tokenConfigured: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "save_failed" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!requestIsSecure(request)) return NextResponse.json({ error: "https_required" }, { status: 400 });
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) return locked;
  const config = await getConfig(auth.session.familyId);
  if (!config) return NextResponse.json({ error: "not_configured" }, { status: 400 });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);
  try {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.accountId)}/ai/run/${MODEL}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "A simple appetizing photograph of a bowl of fresh vegetable soup on a table, natural light, no text.", steps: 4 }),
      signal: controller.signal,
      cache: "no-store",
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || payload?.success !== true || typeof payload?.result?.image !== "string") {
      return NextResponse.json({ error: "connection_failed" }, { status: 502 });
    }
    return NextResponse.json({ connected: true });
  } catch {
    return NextResponse.json({ error: "connection_failed" }, { status: 502 });
  } finally {
    clearTimeout(timeout);
  }
}
