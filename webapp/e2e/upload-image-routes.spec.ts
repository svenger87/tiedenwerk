import { expect, test } from "@playwright/test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { POST as catalogueUpload } from "../src/app/api/catalogue/upload-image/route";
import { POST as recipeUpload } from "../src/app/api/recipes/upload-image/route";
import { POST as vehicleUpload } from "../src/app/api/vehicles/upload-image/route";
import { STUB_FAMILY, installRouteDbStub, routeDbAnswer, stubCookie } from "./helpers/route-db-stub";

/**
 * The three picture uploads (a recipe, a device in the catalogue, a car):
 * a signed-in family's JPEG, PNG or WebP up to 5 MB is stored in that
 * family's folder, and everything else is refused with nothing written.
 *
 * The handlers run in process, on a stub session and a folder of the test's own.
 */
installRouteDbStub();

const OTHER_FAMILY = "c1a0de00-5e55-4000-8000-0000000fa002";
const MB = 1024 * 1024;
const PNG = Buffer.from("89504e470d0a1a0a", "hex");

const realFetch = globalThis.fetch;
const realFilesDir = process.env.FILES_DIR;
let root = "";

test.beforeAll(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const db = routeDbAnswer(input, init);
    if (db) return db;
    throw new TypeError("fetch failed");
  }) as typeof fetch;
});
test.afterAll(() => {
  globalThis.fetch = realFetch;
});
test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "e2e-upload-image-"));
  process.env.FILES_DIR = root;
});
test.afterEach(() => {
  if (realFilesDir === undefined) delete process.env.FILES_DIR;
  else process.env.FILES_DIR = realFilesDir;
  rmSync(root, { recursive: true, force: true });
});

/** Every file under the storage folder, as paths inside it. */
const stored = () =>
  readdirSync(root, { recursive: true }).map(String).filter((p) => statSync(join(root, p)).isFile());

const file = (type: string, bytes: Buffer | number = PNG) =>
  new File([new Uint8Array(typeof bytes === "number" ? Buffer.alloc(bytes, 1) : bytes)], "picture", { type });

function request(fields: Record<string, string | File>, cookie: string | null = stubCookie) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return new NextRequest("http://localhost/api/upload-image", { method: "POST", body, headers: cookie ? { cookie } : {} });
}

for (const { name, bucket, POST } of [
  { name: "recipes", bucket: "recipe-images", POST: recipeUpload },
  { name: "catalogue", bucket: "device-images", POST: catalogueUpload },
  { name: "vehicles", bucket: "vehicle-images", POST: vehicleUpload },
]) {
  test.describe(`${name}/upload-image`, () => {
    test("stores the picture in the family's folder and answers its address", async () => {
      const res = await POST(request({ image: file("image/png"), family_id: STUB_FAMILY }));
      const body = await res.json();
      expect(res.status, JSON.stringify(body)).toBe(200);
      expect(body.path).toMatch(new RegExp(`^${STUB_FAMILY}/\\d+-[^/]+\\.png$`));
      expect(body.url).toBe(`/storage/v1/object/public/${bucket}/${body.path}`);
      expect(stored()).toEqual([join(bucket, body.path)]);
      expect(readFileSync(join(root, bucket, body.path)).equals(PNG)).toBe(true);
    });

    test("takes exactly 5 MB and refuses one byte more", async () => {
      expect((await POST(request({ image: file("image/jpeg", 5 * MB), family_id: STUB_FAMILY }))).status).toBe(200);
      expect(stored()).toHaveLength(1);
      const res = await POST(request({ image: file("image/jpeg", 5 * MB + 1), family_id: STUB_FAMILY }));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain("too large");
      expect(stored()).toHaveLength(1);
    });

    test("refuses what is not a JPEG, PNG or WebP", async () => {
      for (const type of ["image/svg+xml", "image/gif", "text/html", "application/pdf", ""]) {
        const res = await POST(request({ image: file(type), family_id: STUB_FAMILY }));
        expect(res.status, type).toBe(400);
        expect((await res.json()).error, type).toContain("Invalid file type");
      }
      expect(stored()).toEqual([]);
    });

    test("refuses another family's id, a missing one, a missing picture and a caller who is not signed in", async () => {
      const image = file("image/png");
      expect((await POST(request({ image, family_id: OTHER_FAMILY }))).status, "another family").toBe(401);
      expect((await POST(request({ image }))).status, "no family_id").toBe(400);
      expect((await POST(request({ family_id: STUB_FAMILY }))).status, "no picture").toBe(400);
      expect((await POST(request({ image, family_id: STUB_FAMILY }, null))).status, "not signed in").toBe(401);
      expect(stored()).toEqual([]);
    });

    test("without a storage folder it says what is missing", async () => {
      delete process.env.FILES_DIR;
      const realError = console.error;
      console.error = () => {}; // the route logs why, with a stack
      const res = await POST(request({ image: file("image/webp"), family_id: STUB_FAMILY })).finally(() => {
        console.error = realError;
      });
      expect(res.status).toBe(503);
      expect((await res.json()).error).toContain("storage volume");
    });
  });
}
