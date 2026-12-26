import { test, expect } from "@playwright/test";
import { NextRequest } from "next/server";
import { POST as recipeImport } from "../src/app/api/recipes/import/route";
import { GET as chefkochSearch } from "../src/app/api/recipes/search/route";
import { stubSessionAnswer, stubSessionCookie, withStubSession } from "./helpers/stub-session";

/**
 * What the import route tells the screen when it can't import, and what it
 * no longer makes up when it can.
 *
 * Every failure reached the family as "Rezept konnte nicht importiert
 * werden" — the route's reason ("No recipe found on this page…") was thrown
 * away by the screen. The route now says which failure it was in `code`.
 * And a page without a yield was saved as "4 Portionen", a page without a
 * name as "Unbenanntes Rezept" in German whatever the board's language, and
 * a difficulty was guessed from the number of ingredients.
 *
 * No network: pages come from a stub fetch, the session from
 * helpers/stub-session.ts, and the hosts below don't resolve (.example,
 * .invalid), so safeFetch's own address check still runs and passes them on.
 */

withStubSession();

const realFetch = globalThis.fetch;
const pages = new Map<string, () => Response>();
const asked: string[] = [];

test.beforeAll(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const db = stubSessionAnswer(input, init);
    if (db) return db;
    const url = String(input instanceof Request ? input.url : input);
    asked.push(url);
    const page = pages.get(url);
    if (page) return page();
    throw new TypeError("fetch failed");
  }) as typeof fetch;
});
test.afterAll(() => {
  globalThis.fetch = realFetch;
});

const html = (recipe: Record<string, unknown>) =>
  new Response(
    `<html><head><script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "Recipe", ...recipe })}</script></head><body></body></html>`,
    { status: 200, headers: { "content-type": "text/html" } },
  );

const importUrl = (url: string) =>
  recipeImport(
    new NextRequest("http://localhost/api/recipes/import", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: stubSessionCookie },
      body: JSON.stringify({ url }),
    }),
  );

test("a page without a recipe says so", async () => {
  pages.set("https://rezepte.example/leer", () => new Response("<html><body>Hallo</body></html>", { status: 200 }));
  const res = await importUrl("https://rezepte.example/leer");
  expect(res.status).toBe(404);
  expect(await res.json()).toMatchObject({ code: "no_recipe" });
});

test("a site that can't be reached is not 'no recipe'", async () => {
  const res = await importUrl("https://nicht-erreichbar.invalid/rezept");
  expect(res.status).toBe(502);
  expect(await res.json()).toMatchObject({ code: "unreachable" });

  pages.set("https://rezepte.example/weg", () => new Response("gone", { status: 410 }));
  expect(await (await importUrl("https://rezepte.example/weg")).json()).toMatchObject({ code: "unreachable" });
});

test("not a web address, and a private one, are told apart", async () => {
  expect(await (await importUrl("kein link")).json()).toMatchObject({ code: "invalid_url" });
  // The SSRF guard is untouched: a private address is refused before any fetch.
  const before = asked.length;
  const res = await importUrl("http://127.0.0.1:9/recipe");
  expect(res.status).toBe(400);
  expect(await res.json()).toMatchObject({ code: "blocked" });
  const r2 = await importUrl("http://10.0.0.1/recipe");
  expect(await r2.json()).toMatchObject({ code: "blocked" });
  expect(asked.length).toBe(before);
});

test("a recipe comes back with only what the page said", async () => {
  pages.set("https://rezepte.example/kuchen", () =>
    html({
      recipeIngredient: ["1,5 kg Äpfel", "½ TL Zimt", "1/2 Bund Minze", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16"],
      recipeInstructions: "Schälen.\nBacken.",
    }),
  );
  const res = await importUrl("https://rezepte.example/kuchen");
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.title).toBe(""); // the screen names it, in the board's language
  expect(body.servings).toBeNull(); // no yield on the page
  expect(body.difficulty).toBeNull(); // 19 ingredients used to make it "schwer"
  expect(body.total_time_minutes).toBeNull();
  expect(body.ingredients.slice(0, 3)).toMatchObject([
    { name: "Äpfel", quantity: 1.5, unit: "kg" },
    { name: "Zimt", quantity: 0.5, unit: "TL" },
    { name: "Minze", quantity: 0.5, unit: "Bund" },
  ]);
});

test("a yield on the page is still read", async () => {
  pages.set("https://rezepte.example/suppe", () => html({ name: "Suppe", recipeYield: "6 Portionen", recipeIngredient: [] }));
  const body = await (await importUrl("https://rezepte.example/suppe")).json();
  expect(body).toMatchObject({ title: "Suppe", servings: 6 });
});

test("a yield without a number is no servings, not 4", async () => {
  const yields: unknown[] = ["eine Form", "Für ein Blech", "0 Portionen", [], {}, [""], { value: "ein Kuchen" }];
  for (const [i, recipeYield] of yields.entries()) {
    const url = `https://rezepte.example/kuchen-${i}`;
    pages.set(url, () => html({ name: "Kuchen", recipeYield, recipeIngredient: [] }));
    const body = await (await importUrl(url)).json();
    expect(body, JSON.stringify(recipeYield)).toMatchObject({ title: "Kuchen", servings: null });
  }
  // …while a number anywhere in it is still read.
  pages.set("https://rezepte.example/blech", () => html({ name: "Blech", recipeYield: ["12 Stück"], recipeIngredient: [] }));
  expect(await (await importUrl("https://rezepte.example/blech")).json()).toMatchObject({ servings: 12 });
});

test("a page that is not UTF-8 keeps its umlauts", async () => {
  const page = (head: string) =>
    `<html><head>${head}<script type="application/ld+json">{"@type":"Recipe","name":"Käsespätzle","recipeIngredient":"200 g Käse"}</script></head></html>`;
  const latin1 = (text: string) => Buffer.from(text, "latin1");
  const cases: [name: string, body: () => BodyInit, type: string][] = [
    ["header", () => latin1(page("")), "text/html; charset=ISO-8859-1"],
    ["meta", () => latin1(page('<meta charset="iso-8859-1">')), "text/html"],
    ["http-equiv", () => latin1(page('<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">')), "text/html"],
    ["unknown name, then meta", () => latin1(page("<meta charset=latin1>")), "text/html; charset=nonsense"],
    ["utf-8, said nowhere", () => page(""), "text/html"],
    // Longer than what is looked at for the <meta>, and cut inside a letter.
    [
      "utf-8 in pieces",
      () => {
        const bytes = new TextEncoder().encode(page(`<!-- ${"ä".repeat(5000)} -->`));
        return new ReadableStream<Uint8Array>({
          start(c) {
            for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
            c.close();
          },
        });
      },
      "text/html; charset=utf-8",
    ],
  ];
  for (const [name, body, type] of cases) {
    pages.set("https://rezepte.example/spaetzle", () => new Response(body(), { status: 200, headers: { "content-type": type } }));
    const res = await importUrl("https://rezepte.example/spaetzle");
    expect(res.status, name).toBe(200);
    expect(await res.json(), name).toMatchObject({ title: "Käsespätzle", ingredients: [{ name: "Käse", quantity: 200, unit: "g", group_name: null }] });
  }
});

test("the Chefkoch search leaves an unknown difficulty unknown", async () => {
  pages.set(
    "https://api.chefkoch.de/v2/search-gateway/recipes?query=Suppe&limit=20&offset=0&orderBy=1",
    () =>
      new Response(
        JSON.stringify({
          count: 2,
          results: [
            { recipe: { id: "1", title: "A", difficulty: 3, isPlus: false } },
            { recipe: { id: "2", title: "B", isPlus: false } },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  );
  const res = await chefkochSearch(new NextRequest("http://localhost/api/recipes/search?q=Suppe"));
  const body = await res.json();
  expect(body.results.map((r: { difficulty: string | null }) => r.difficulty)).toEqual(["schwer", null]);
});

test("a Chefkoch outage is an error, not an empty result", async () => {
  // Neither the API nor the fallback page answers.
  const res = await chefkochSearch(new NextRequest("http://localhost/api/recipes/search?q=Nichts"));
  expect(res.status).toBe(500);
});
