import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/*
  The screens a household sees name no car maker. Every car is the same card
  and the same settings form now, so "Tesla" on the widget picker, the image
  hint or the plugin description was left over from when the one car was a
  Tesla — and on a household with a Renault it read as a bug.

  A brand may appear only where it names the vendor the household picks
  (the vendor picker's name and description) and in
  the settings search's synonyms, so typing "tesla" still finds the page.
  The namespaces of the old Tesla screens (`tesla`, `settings.tesla`) are
  gone, not left behind for translators.
*/

const MESSAGES = resolve(__dirname, "..", "messages");
const LOCALES = ["en", "de", "fr", "zh"] as const;
/**
 * Latin names on word boundaries; the Chinese ones without (Chinese has no
 * spaces between words). 现代 (Hyundai, also "modern") and 大众 (Volkswagen,
 * also "the public") are everyday words and stay out.
 */
const BRAND = /\b(tesla|bmw|kia|hyundai|polestar|volvo|vw|volkswagen|renault)\b|特斯拉|宝马|起亚|沃尔沃|雷诺|极星/i;

/** Where a brand is the point. A trailing `*` covers one key segment. */
const ALLOWED = [
  "settings.vehicles.driver.tesla",
  "settings.vehicles.driverDescription.*",
  "settingsSearch.keywords.vehicles",
];

type Catalogue = { [key: string]: string | Catalogue };

const read = (locale: string) => JSON.parse(readFileSync(join(MESSAGES, `${locale}.json`), "utf8")) as Catalogue;

function leaves(catalogue: Catalogue, prefix = ""): Array<[string, string]> {
  return Object.entries(catalogue).flatMap(([k, v]) =>
    typeof v === "string" ? [[`${prefix}${k}`, v] as [string, string]] : leaves(v, `${prefix}${k}.`),
  );
}

const allowed = (key: string) =>
  ALLOWED.some((pattern) => {
    const want = pattern.split(".");
    const got = key.split(".");
    return want.length === got.length && want.every((part, i) => part === "*" || part === got[i]);
  });

/** Message keys outside the allowlist whose text names a car maker. */
function brandedStrings(catalogue: Catalogue): string[] {
  return leaves(catalogue)
    .filter(([key, value]) => !allowed(key) && BRAND.test(value))
    .map(([key, value]) => `${key}: ${value}`);
}

test("the check finds a brand outside the allowlist, and lets the vendor picker name one", () => {
  const catalogue: Catalogue = {
    settings: {
      vehicles: { driver: { tesla: "Tesla" }, driverDescription: { "generic-ev": "VW, BMW, Kia" }, imageHint: "a Tesla render" },
    },
    vehicles: { drivers: { tesla: { displayName: "Tesla", other: "Tesla data" } } },
    plain: "Teslaville is not a brand word, nor is kiane",
    // Chinese writes the makers in characters, with no word boundary around them.
    zh: { hint: "上传一张特斯拉的照片", volvo: "我的沃尔沃", modern: "现代化的大众交通" },
  };
  expect(brandedStrings(catalogue)).toEqual([
    "settings.vehicles.imageHint: a Tesla render",
    "vehicles.drivers.tesla.displayName: Tesla",
    "vehicles.drivers.tesla.other: Tesla data",
    "zh.hint: 上传一张特斯拉的照片",
    "zh.volvo: 我的沃尔沃",
  ]);
});

for (const locale of LOCALES) {
  test(`${locale}: no message names a car maker outside the vendor picker and the search synonyms`, () => {
    expect(brandedStrings(read(locale))).toEqual([]);
  });

  test(`${locale}: the old Tesla namespaces are gone`, () => {
    const catalogue = read(locale);
    expect(catalogue.tesla).toBeUndefined();
    expect((catalogue.settings as Catalogue).tesla).toBeUndefined();
  });

  test(`${locale}: the image hint names no brand`, () => {
    const hint = ((read(locale).settings as Catalogue).vehicles as Catalogue).imageHint as string;
    expect(hint).toBeTruthy();
    expect(hint).not.toMatch(BRAND);
  });
}

test("the layout editor calls the widget Vehicles", () => {
  const widgets = (((read("en").settings as Catalogue).layouts as Catalogue).editor as Catalogue).widgets as Catalogue;
  expect(widgets.vehicles).toBe("Vehicles");
});
