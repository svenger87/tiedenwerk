/**
 * Why an import from a link failed, as /api/recipes/import says it (`code`
 * beside the English `error`), and the sentence the screen shows for it.
 * The screens used to throw the reason away and say "Rezept konnte nicht
 * importiert werden" whatever happened.
 */

export const RECIPE_IMPORT_ERROR_CODES = ["invalid_url", "blocked", "unreachable", "no_recipe", "failed"] as const;
export type RecipeImportErrorCode = (typeof RECIPE_IMPORT_ERROR_CODES)[number];

/** Thrown by the client when the route refuses; `code` is one of the above. */
export class RecipeImportError extends Error {
  constructor(public readonly code: RecipeImportErrorCode, message: string) {
    super(message);
    this.name = "RecipeImportError";
  }
}

/** The code from a reply body, "failed" for anything unknown (an older server, a proxy's error page). */
export function importErrorCode(body: unknown): RecipeImportErrorCode {
  const code = body && typeof body === "object" ? (body as { code?: unknown }).code : undefined;
  return RECIPE_IMPORT_ERROR_CODES.includes(code as RecipeImportErrorCode) ? (code as RecipeImportErrorCode) : "failed";
}

/** The message key under `recipes.importError`. */
export function importErrorKey(error: unknown): `importError.${RecipeImportErrorCode}` {
  const code = error instanceof RecipeImportError ? error.code : "failed";
  return `importError.${code}`;
}
