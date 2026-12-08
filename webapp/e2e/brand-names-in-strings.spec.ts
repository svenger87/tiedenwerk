import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/*
  The screens a household sees name no car maker. Every car is the same card
  and the same settings form now, so "Tesla" on the widget picker, the image
  hint or the plugin description was left over from when the one car was a
  Tesla — and on a household with a Renault it read as a bug.

  A brand may appear only where it names the vendor the household picks
  (the vendor picker's name and description, a driver's display name) and in
  the settings search's synonyms, so typing "tesla" still finds the page.
  The namespaces of the old Tesla screens (`tesla`, `settings.tesla`) are
  gone, not left behind for translators.
*/

const MESSAGES = resolve(__dirname, "..", "messages");
const LOCALES = ["en", "de", "fr", "zh"] as const;
const BRAND = /\b(tesla|bmw|kia|hyundai|polestar|volvo|vw|volkswagen|renault)\b/i;

/** Where a brand is the point. A trailing `*` covers one key segment. */
const ALLOWED = [
  "settings.vehicles.driver.tesla",
  "settings.vehicles.driverDescription.*",
  "vehicles.drivers.*.displayName",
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
  };
  expect(brandedStrings(catalogue)).toEqual([
    "settings.vehicles.imageHint: a Tesla render",
    "vehicles.drivers.tesla.other: Tesla data",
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
