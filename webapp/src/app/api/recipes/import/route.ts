import { NextRequest, NextResponse } from "next/server";
import { validateExternalUrl } from "@/lib/validate-external-url";
import { safeFetch, isBlockedAddressError } from "@/lib/safe-fetch";
import { extractRecipeFromHtml, statedServings } from "@/lib/recipe-json-ld";
import type { RecipeImportErrorCode } from "@/lib/recipe-import-errors";
import { browserCompatibleUserAgent } from "@/lib/user-agent";
import { requireSession } from "@/lib/require-session";
import { META_BYTES, pageDecoder } from "@/lib/page-charset";
import { getImageUrl, parseDuration, parseIngredientLines, parseInstructions } from "@/lib/recipe-import";

// Parsed recipe result
interface ParsedRecipe {
  /** Empty when the page names none; the screen says "Unbenanntes Rezept" in its own language. */
  title: string;
  description: string | null;
  source_url: string;
  source_domain: string;
  image_url: string | null;
  servings: number | null;
  prep_time_minutes: number | null;
  cook_time_minutes: number | null;
  total_time_minutes: number | null;
  difficulty: "einfach" | "mittel" | "schwer" | null;
  instructions: { step: number; text: string }[];
  ingredients: {
    name: string;
    quantity: number | null;
    unit: string | null;
    notes: string | null;
    category: string | null;
    group_name: string | null;
    sort_order: number;
  }[];
}

// Get domain from URL
function getDomain(url: string): string {
  try {
    const urlObj = new URL(url);
    return urlObj.hostname.replace("www.", "");
  } catch {
    return "unknown";
  }
}

/**
 * A refusal the screen can explain. `code` says which ("Auf dieser Seite
 * wurde kein Rezept gefunden"); `error` stays the English sentence for logs
 * and older screens. Every one of these used to reach the family as
 * "Rezept konnte nicht importiert werden".
 */
function refuse(code: RecipeImportErrorCode, error: string, status: number) {
  return NextResponse.json({ error, code }, { status });
}

/**
 * How much of a page we will read. Recipe pages are tens to hundreds of
 * kilobytes; anything past this is not a recipe.
 */
const MAX_PAGE_BYTES = 4 * 1024 * 1024;

/**
 * Read a response body up to `limit`, then stop.
 *
 * Deliberately not `response.text()` followed by a length check: that
 * buffers the whole document before deciding, so an enormous page is
 * already in memory by the time it would be rejected.
 */
async function readCapped(response: Response, limit: number): Promise<string> {
  if (!response.body) return response.text();

  const reader = response.body.getReader();
  const contentType = response.headers.get("content-type");
  // Held back until there is enough of the page to see its <meta charset>.
  let start: Uint8Array = new Uint8Array(0);
  let decoder: TextDecoder | null = null;
  let text = "";
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (decoder) {
        // stream: true so a multi-byte character split across chunks isn't
        // mangled into a replacement character.
        text += decoder.decode(value, { stream: true });
      } else {
        start = Buffer.concat([start, value]);
        if (start.length >= META_BYTES) {
          decoder = pageDecoder(contentType, start);
          text = decoder.decode(start, { stream: true });
        }
      }
      if (bytes >= limit) break;
    }
    text += decoder ? decoder.decode() : pageDecoder(contentType, start).decode(start);
  } finally {
    void reader.cancel().catch(() => {});
  }
  return text;
}

export async function POST(request: NextRequest) {
  // A signed-in device only. This route fetches whatever URL it is given, so
  // without a session it would fetch on behalf of anyone who can reach the
  // server (e2e/api-route-auth.spec.ts holds every such route to this).
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  try {
    const body = await request.json();
    const { url } = body;

    if (!url || typeof url !== "string") {
      return refuse("invalid_url", "URL is required", 400);
    }

    // Shape check first, so a typo gets a clear 400 rather than a
    // network error. The real SSRF work happens in safeFetch below.
    const validated = validateExternalUrl(url);
    if (!validated.ok) {
      return NextResponse.json(
        {
          error: "Invalid URL format",
          reason: validated.reason,
          code: (validated.reason === "private-or-loopback-host" ? "blocked" : "invalid_url") satisfies RecipeImportErrorCode,
        },
        { status: 400 }
      );
    }
    const parsedUrl = validated.url;

    // safeFetch, not fetch. validate-external-url documents in its own
    // header what it does NOT cover — DNS rebinding and redirects — and
    // this route pastes in a URL from the user and fetches it
    // immediately, which makes both reachable. `fetch` defaults to
    // redirect: "follow", so a public host answering
    // `302 Location: http://10.0.0.1/admin` was fetched with no
    // re-check at all, and a hostname whose A record points at
    // 169.254.169.254 passed the check outright.
    //
    // Every other route that fetches a user-supplied URL already moved
    // to safeFetch; this one was missed.
    let response: Response;
    try {
      response = await safeFetch(parsedUrl.toString(), {
        headers: {
          "User-Agent": browserCompatibleUserAgent("recipe import"),
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "de-DE,de;q=0.9,en;q=0.8",
        },
        signal: AbortSignal.timeout(12_000),
      });
    } catch (err) {
      // Also a refusal at connection time, which arrives wrapped.
      if (isBlockedAddressError(err)) {
        return refuse("blocked", "That address is not reachable on the public internet.", 400);
      }
      // A name that does not resolve, a refused connection, the timeout:
      // the site could not be reached, which is not the same as no recipe.
      console.error("Recipe import: could not reach the page:", err);
      return refuse("unreachable", "The page could not be reached.", 502);
    }

    if (!response.ok) {
      return refuse("unreachable", `Failed to fetch URL: ${response.status}`, 400);
    }

    // Read with a cap rather than response.text(). The timeout bounds
    // how long a page may take, not how large it may be — a hostile or
    // merely enormous page was buffered whole before anything looked at
    // it, which is an OOM for the entire household. Same reasoning as
    // readCapped in api/news/discover.
    const html = await readCapped(response, MAX_PAGE_BYTES);

    // Extract recipe from JSON-LD
    const schemaRecipe = extractRecipeFromHtml(html);

    if (!schemaRecipe) {
      return refuse("no_recipe", "No recipe found on this page. The site may not support structured recipe data.", 404);
    }

    // Parse the recipe
    const parsedRecipe: ParsedRecipe = {
      title: (schemaRecipe.name || "").trim(),
      description: schemaRecipe.description || null,
      source_url: url,
      source_domain: getDomain(url),
      image_url: getImageUrl(schemaRecipe.image, parsedUrl.toString()),
      // Only what the page says: no yield, or one without a number ("eine
      // Form"), is no servings, not "4".
      servings: statedServings(schemaRecipe.recipeYield),
      prep_time_minutes: parseDuration(schemaRecipe.prepTime),
      cook_time_minutes: parseDuration(schemaRecipe.cookTime),
      total_time_minutes: parseDuration(schemaRecipe.totalTime),
      // Schema.org has no difficulty. This used to be guessed from the
      // number of ingredients and shown as if the page had said so.
      difficulty: null,
      instructions: parseInstructions(schemaRecipe.recipeInstructions),
      ingredients: parseIngredientLines(schemaRecipe.recipeIngredient).map((ing, index) => ({
        ...ing,
        category: null, // Could be enhanced with category detection
        sort_order: index,
      })),
    };

    // Calculate total time if not provided
    if (!parsedRecipe.total_time_minutes && (parsedRecipe.prep_time_minutes || parsedRecipe.cook_time_minutes)) {
      parsedRecipe.total_time_minutes =
        (parsedRecipe.prep_time_minutes || 0) + (parsedRecipe.cook_time_minutes || 0);
    }

    return NextResponse.json(parsedRecipe);
  } catch (error) {
    console.error("Error importing recipe:", error);
    if (isBlockedAddressError(error)) {
      return refuse("blocked", "That address is not reachable on the public internet.", 400);
    }
    // The cause stays in the server log; the reply says only that it failed.
    return refuse("failed", "Failed to import recipe", 500);
  }
}
