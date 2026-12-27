import { JSDOM } from "jsdom";
import type { parseInstructions } from "@/lib/recipe-import";

export interface SchemaOrgRecipe {
  "@type": string | string[];
  name?: string;
  description?: string;
  image?: string | string[] | { url: string }[];
  author?: string | { name?: string } | { name?: string }[];
  prepTime?: string;
  cookTime?: string;
  totalTime?: string;
  recipeYield?: string | number | (string | number)[] | { value?: string | number };
  recipeIngredient?: string | string[];
  recipeInstructions?: Parameters<typeof parseInstructions>[0];
  recipeCuisine?: string | string[];
  recipeCategory?: string | string[];
  keywords?: string | string[];
  aggregateRating?: {
    ratingValue?: number | string;
    ratingCount?: number | string;
    reviewCount?: number | string;
  };
  nutrition?: {
    calories?: string;
    [key: string]: string | undefined;
  };
  video?: { name?: string; thumbnailUrl?: string };
}

export function parseRecipeYield(yield_: SchemaOrgRecipe["recipeYield"]): number {
  const value = Array.isArray(yield_) ? yield_[0] : typeof yield_ === "object" ? yield_?.value : yield_;
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : 4;
  if (typeof value !== "string") return 4;

  const match = value.match(/(\d+)/);
  return match ? parseInt(match[1], 10) : 4;
}

/**
 * The servings a page actually states: a positive number in its yield, or
 * null. `parseRecipeYield` falls back to 4 for its other callers; an import
 * must not invent "4 Portionen" from "eine Form" or an empty yield.
 */
export function statedServings(yield_: SchemaOrgRecipe["recipeYield"] | unknown): number | null {
  const value = Array.isArray(yield_) ? yield_[0] : yield_ !== null && typeof yield_ === "object" ? (yield_ as { value?: unknown }).value : yield_;
  if (typeof value === "number") return Number.isFinite(value) && value >= 1 ? Math.round(value) : null;
  if (typeof value !== "string") return null;
  const match = value.match(/(\d+)/);
  const n = match ? parseInt(match[1], 10) : 0;
  return n > 0 ? n : null;
}

function isRecipeType(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(isRecipeType);
  return typeof value === "string" && /(?:^|[/#])Recipe$/.test(value);
}

function findRecipe(data: unknown): SchemaOrgRecipe | null {
  const pending: unknown[] = [data];
  const seen = new Set<object>();

  while (pending.length > 0 && seen.size < 50_000) {
    const value = pending.pop();
    if (!value || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);

    if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index--) pending.push(value[index]);
      continue;
    }

    const item = value as Record<string, unknown>;
    if (isRecipeType(item["@type"])) return item as unknown as SchemaOrgRecipe;
    // A recipe can be in @graph, an array at the root, or nested in a
    // mainEntity/itemListElement wrapper. Only object values can contain it.
    const children = Object.values(item);
    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index];
      if (child && typeof child === "object") pending.push(child);
    }
  }

  return null;
}

/** The fields a family reads. An address in `image` is escaped the same way ("?a=1&amp;b=2"). */
const TEXT_FIELDS = ["name", "description", "image", "recipeYield", "recipeIngredient", "recipeInstructions"] as const;

/**
 * Many sites put HTML into these fields: "Mac &amp; Cheese", "180 &deg;C",
 * "<p>…</p>". Their entities are decoded and their tags dropped, a break or
 * the end of a block becoming a new line.
 */
function withPlainText(recipe: SchemaOrgRecipe, document: Document): SchemaOrgRecipe {
  const decoder = document.createElement("textarea");
  const plain = (text: string): string => {
    let out = text;
    if (out.includes("&")) {
      // A textarea's content is text: entities are decoded, tags stay as written.
      decoder.innerHTML = out.replace(/<\/textarea/gi, "");
      out = decoder.value;
    }
    return out
      .replace(/<br\s*\/?>|<\/(?:p|div|li|h[1-6])\s*>/gi, "\n")
      .replace(/<\/?[a-z][^<>]*>/gi, "")
      .replace(/\u00a0/g, " ")
      .trim();
  };
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return plain(value);
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, key.startsWith("@") ? v : walk(v)]));
    }
    return value;
  };
  const out = { ...recipe } as Record<string, unknown>;
  for (const field of TEXT_FIELDS) if (field in out) out[field] = walk(out[field]);
  if (typeof out.name === "string") out.name = out.name.replace(/\s+/g, " ");
  return out as unknown as SchemaOrgRecipe;
}

/** Find the first Schema.org Recipe in a page's JSON-LD scripts. */
export function extractRecipeFromHtml(html: string): SchemaOrgRecipe | null {
  const dom = new JSDOM(html);
  try {
    for (const script of dom.window.document.querySelectorAll("script[type]")) {
      // HTML permits quoted and unquoted attribute values. Several recipe
      // sites, including Love and Lemons, use an unquoted JSON-LD type.
      if (script.getAttribute("type")?.trim().toLowerCase() !== "application/ld+json") continue;

      try {
        const recipe = findRecipe(JSON.parse(script.textContent?.trim() ?? ""));
        if (recipe) return withPlainText(recipe, dom.window.document);
      } catch {
        // A malformed JSON-LD script must not hide a valid one later on.
      }
    }
  } finally {
    dom.window.close();
  }

  return null;
}
