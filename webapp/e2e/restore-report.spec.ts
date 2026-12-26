import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createTranslator } from "next-intl";
import { restoreLines } from "../src/lib/backup/restore-report";

/** What the restore page says was left out (#905): real numbers, one line per kind. */

test("rows are added up per page of the app; anything unknown is left out", () => {
  expect(
    restoreLines([
      { kind: "photos", count: 40 },
      { kind: "rows", table: "recipe_ingredients", count: 2 },
      { kind: "rows", table: "recipe_tag_assignments", count: 3 },
      { kind: "rows", table: "a_table_from_tomorrow", count: 1 },
      { kind: "exploded", count: 9 },
      { kind: "settings", count: 0 },
      null,
    ]),
  ).toEqual([
    { kind: "photos", count: 40 },
    { kind: "rows", area: "recipes", count: 5 },
    { kind: "rows", area: "other", count: 1 },
  ]);
  for (const odd of [undefined, null, "x", {}]) expect(restoreLines(odd)).toEqual([]);
});

const source = readFileSync("src/lib/backup/restore-report.ts", "utf8");
const kinds = [...source.slice(source.indexOf("const KINDS"), source.indexOf("] as const")).matchAll(/^ {2}"(\w+)",$/gm)].map((m) => m[1]);
const areas = [...new Set([...source.matchAll(/^ {2}\w+: "(\w+)",$/gm)].map((m) => m[1]))];

for (const locale of ["en", "de", "fr", "zh"]) {
  test(`every kind has a sentence with its number in ${locale}, and every area a name`, () => {
    expect(kinds.length).toBeGreaterThan(7);
    expect(areas.length).toBeGreaterThan(7);
    const messages = JSON.parse(readFileSync(`messages/${locale}.json`, "utf8"));
    const t = createTranslator({ locale, messages, namespace: "join.restoreReport", onError: (e) => { throw e; } }) as (k: string, v?: object) => string;
    for (const kind of kinds) {
      if (kind !== "default_calendar") expect(t(kind, { count: 40 }), kind).toContain("40");
      else expect(t(kind)).toBeTruthy();
    }
    expect(t("rows", { count: 7, area: messages.nav.recipes })).toContain("7");
    for (const area of areas) expect(typeof messages.nav[area], area).toBe("string");
  });
}
