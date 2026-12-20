import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { recipeImageError, saveRecipeImage, validRecipeImage } from "../src/lib/integration-recipe-image";
import { keepRemoteImage, KeepImageError } from "../src/lib/recipe-image-keep";

const family = "11111111-1111-4111-8111-111111111111";

test("recipe images accept public HTTPS and bounded inline pictures only", () => {
  expect(validRecipeImage("https://images.example.org/meal.jpg")).toBe(true);
  for (const size of [1, 2, 3, 5 * 1024 * 1024]) {
    expect(validRecipeImage("data:image/png;base64," + Buffer.alloc(size).toString("base64"))).toBe(true);
  }
  for (const invalid of ["", "AA", "A===", "A=A=", "AA;=", "AA\n=", "===="]) {
    expect(validRecipeImage("data:image/png;base64," + invalid)).toBe(false);
  }
  for (const bad of [false, null, "", "http://example.org/a.jpg", "https://127.0.0.1/p",
    "https://user:pass@example.org/p", "https://[::1]/p", "/storage/v1/object/public/recipe-images/other/a",
    "javascript:alert(1)", "data:image/svg+xml;base64,AAAA", "data:image/png;base64,!!!=",
    "data:image/png;base64," + Buffer.alloc(5 * 1024 * 1024 + 1).toString("base64")]) {
    expect(validRecipeImage(bad)).toBe(false);
  }
});

test("decode actual uploads into local WebP files, ignoring metadata and refusing invalid bytes", async ({}, info) => {
  const root = info.outputPath("files");
  const old = process.env.FILES_DIR;
  process.env.FILES_DIR = root;
  try {
    for (const format of ["png", "jpeg", "webp", "avif"] as const) {
      const bytes = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "#2b6" } })
        .withMetadata().toFormat(format).toBuffer();
      const url = await saveRecipeImage(family, `data:image/${format};base64,${bytes.toString("base64")}`);
      expect(url).toMatch(new RegExp("^/storage/v1/object/public/recipe-images/" + family + "/[a-zA-Z0-9-]+\\.webp$"));
      const file = await readFile(root + url.slice("/storage/v1/object/public".length));
      const meta = await sharp(file).metadata();
      expect(meta).toMatchObject({ format: "webp", width: 1600, height: 800 });
      expect(meta.exif).toBeUndefined();
    }
    await expect(saveRecipeImage(family, "data:image/png;base64,AAAA")).rejects.toMatchObject({ reason: "undecodable" });
    expect(recipeImageError(new KeepImageError("undecodable"))?.status).toBe(400);
    expect(recipeImageError(new KeepImageError("storage"))?.status).toBe(503);
  } finally {
    if (old === undefined) delete process.env.FILES_DIR;
    else process.env.FILES_DIR = old;
  }
});

test("remote image failures identify the cause without leaking private details", async () => {
  for (const [fetchRemote, message] of [
    ...[403, 404, 429].map(status => [async () => new Response(null, { status }), "HTTP " + status] as const),
    [async () => { throw new DOMException("secret", "TimeoutError"); }, "timed out"],
    [async () => { throw new Error("secret"); }, "could not be reached"],
    [async () => new Response("secret", { headers: { "content-type": "text/html" } }), "direct image link"],
    [async () => new Response(null, { headers: { "content-length": "30000000" } }), "20 MiB"],
  ] as const) {
    const err = await keepRemoteImage("https://example.org/a?secret", family, {
      fetchRemote, isBlocked: () => false, scale: async data => data,
      stamp: () => "unused", store: async () => {}, urlFor: key => key,
    }).catch(error => error);
    const response = recipeImageError(err);
    expect(response?.status).toBe(400);
    const body = await response!.json();
    expect(body.error).toContain(message);
    expect(body.error).not.toContain("secret");
  }
});

test("a real JPEG mislabeled as text still goes through the decoder", async () => {
  const bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: "blue" } }).jpeg().toBuffer();
  const result = await keepRemoteImage("https://example.org/a", family, {
    fetchRemote: async () => new Response(new Uint8Array(bytes), { headers: { "content-type": "text/plain" } }),
    isBlocked: () => false, scale: data => sharp(data).webp().toBuffer(),
    stamp: () => "test", store: async () => {}, urlFor: key => key,
  });
  expect(result).toBe(family + "/test.webp");
});
