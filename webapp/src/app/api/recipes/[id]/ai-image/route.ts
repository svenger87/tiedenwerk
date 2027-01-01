import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/db/server";
import { requireSession } from "@/lib/require-session";
import { isFeaturePluginEnabled } from "@/lib/feature-plugin-server";
import { putObject } from "@/lib/files/store";
import { publicStorageUrl } from "@/lib/db/public-url";
import { logApiError } from "@/lib/api-error";
import { getStoredSecrets } from "@/lib/integration-secrets";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MODEL = "@cf/black-forest-labs/flux-1-schnell";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  if (!(await isFeaturePluginEnabled(auth.session.familyId, "ai-recipe-images"))) return NextResponse.json({ error: "plugin_disabled" }, { status: 404 });
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return NextResponse.json({ error: "Invalid recipe" }, { status: 400 });
  }

  const db = createAdminClient();
  try {
    const cloudflare = await getStoredSecrets(auth.session.familyId, "cloudflare_ai_recipe_images") as any;
    const accountId = typeof cloudflare?.accountId === "string" ? cloudflare.accountId.trim() : "";
    const apiToken = typeof cloudflare?.apiToken === "string" ? cloudflare.apiToken.trim() : "";
    if (!accountId || !apiToken) {
      return NextResponse.json({ error: "AI image generation is not configured. Configure Cloudflare in Settings → Plugins." }, { status: 503 });
    }
    const { data: recipe, error } = await db
      .from("recipes")
      .select("id,family_id,title,description,servings,prep_time_minutes,cook_time_minutes,instructions,image_url")
      .eq("id", id)
      .eq("family_id", auth.session.familyId)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) throw error;
    if (!recipe) return NextResponse.json({ error: "Recipe not found" }, { status: 404 });

    const { data: ingredients, error: ingredientError } = await db
      .from("recipe_ingredients")
      .select("name,quantity,unit,notes")
      .eq("recipe_id", id)
      .order("sort_order", { ascending: true });
    if (ingredientError) throw ingredientError;

    // The user can edit the localized prompt in the recipe dialog. Keep a
    // concise visual-quality suffix so the food remains the dominant subject.
    const requestBody = await request.json().catch(() => ({}));
    const userPrompt = typeof requestBody?.prompt === "string"
      ? requestBody.prompt.replace(/\s+/g, " ").trim().slice(0, 1500)
      : "";
    if (!userPrompt) {
      return NextResponse.json({ error: "Please enter an image description." }, { status: 400 });
    }
    const visualDirection = " Photorealistic professional cookbook food photography. The finished dish is the clear hero and fills most of the frame; focus on the most important recipe ingredients. Clean appetizing plating, natural light, realistic textures and colors, quiet uncluttered background. No invented ingredients, unrelated side dishes, text, watermark, people, packaging or collage.";
    const prompt = `${userPrompt}${visualDirection}`.slice(0, 1500);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 105_000);
    let response: Response;
    let payload: any;
    try {
      response = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${MODEL}`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ prompt, steps: 4 }),
          signal: controller.signal,
          cache: "no-store",
        },
      );
      payload = await response.json().catch(() => null);
    } finally {
      clearTimeout(timeout);
    }
    const base64 = payload?.result?.image;
    if (!response.ok || payload?.success !== true || typeof base64 !== "string") {
      const detail = payload?.errors?.[0]?.message;
      return NextResponse.json({ error: detail || "The image provider could not generate an image." }, { status: 502 });
    }

    const bytes = Buffer.from(base64, "base64");
    if (bytes.length < 1000 || bytes.length > 12 * 1024 * 1024) {
      return NextResponse.json({ error: "The image provider returned an invalid image." }, { status: 502 });
    }
    const key = `${auth.session.familyId}/${id}/${Date.now()}-${randomUUID()}.png`;
    await putObject("recipe-images", key, new Uint8Array(bytes));
    const imageUrl = publicStorageUrl("recipe-images", key);
    const { error: updateError } = await db
      .from("recipes")
      .update({ image_url: imageUrl })
      .eq("id", id)
      .eq("family_id", auth.session.familyId);
    if (updateError) throw updateError;

    return NextResponse.json({ image_url: imageUrl });
  } catch (error) {
    await logApiError("recipes/ai-image", error);
    return NextResponse.json({ error: "Could not generate or save the recipe image." }, { status: 500 });
  }
}
