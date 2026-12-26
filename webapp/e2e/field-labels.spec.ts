import { test, expect } from "@playwright/test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/**
 * Every field says what it is for. A label drawn beside a field is only its
 * name when the two are connected (htmlFor and id, or aria-labelledby); a
 * select's trigger in particular takes no name from the value it shows, so a
 * new event had two unnamed pickers, the person and the calendar. A
 * placeholder is no name: it is gone once something is typed.
 *
 * The companion of icon-button-labels.spec.ts, for fields.
 */
const SRC = join(__dirname, "..", "src");
const FIELD_TAGS = new Set([
  "input", "select", "textarea", "Input", "Textarea", "SelectTrigger", "Slider", "Switch", "Checkbox", "SegmentedControl",
]);
/** Inputs nobody meets as a field, or that name themselves by their value. */
const NAMELESS_TYPES = /^["'](hidden|submit|button|reset)["']$/;

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

function attr(el: Opening, name: string): string | undefined {
  for (const p of el.attributes.properties) {
    if (ts.isJsxAttribute(p) && p.name.getText() === name) return p.initializer?.getText() ?? "";
  }
  return undefined;
}

/** `"x"`, `{"x"}` and `{x}` compared by what is inside. */
const value = (initializer: string) => initializer.replace(/^\{([\s\S]*)\}$/, "$1").trim();

function unnamedFields(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const labelled = new Set<string>();
  const fields: Opening[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const target = attr(n, "htmlFor");
      if (target !== undefined) labelled.add(value(target));
      if (FIELD_TAGS.has(n.tagName.getText())) fields.push(n);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);

  const insideALabel = (el: Opening) => {
    for (let n: ts.Node = el.parent; n; n = n.parent) {
      if (ts.isJsxElement(n) && /^(label|Label)$/.test(n.openingElement.tagName.getText()) && n.openingElement !== el) return true;
    }
    return false;
  };
  return fields
    .filter((el) => {
      // Spread props can carry the name (the ui/ wrappers).
      if (el.attributes.properties.some(ts.isJsxSpreadAttribute)) return false;
      if (["aria-label", "aria-labelledby", "title"].some((name) => attr(el, name) !== undefined)) return false;
      if (attr(el, "aria-hidden") !== undefined || NAMELESS_TYPES.test(attr(el, "type") ?? "")) return false;
      const id = attr(el, "id");
      if (id !== undefined && labelled.has(value(id))) return false;
      // A field component handing on its caller's id: the label is the caller's.
      if (id !== undefined && value(id) === "id") return false;
      // A file input that is not drawn is opened by a button, which has the name.
      if (attr(el, "type") === '"file"' && /\bhidden\b|display: "none"/.test(`${attr(el, "className")} ${attr(el, "style")}`)) return false;
      return !insideALabel(el);
    })
    .map((el) => `${relative(SRC, file)}:${sf.getLineAndCharacterOfPosition(el.getStart()).line + 1} <${el.tagName.getText()}>`);
}

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return tsxFiles(full);
    return entry.endsWith(".tsx") ? [full] : [];
  });
}

test("the scanner tells a named field from an unnamed one", () => {
  const check = (jsx: string) => unnamedFields(join(SRC, "x.tsx"), `const a = (${jsx});`);
  // A label beside the field, connected to nothing.
  expect(check(`<div><Label>{t("person")}</Label><SelectTrigger><SelectValue /></SelectTrigger></div>`)).toHaveLength(1);
  expect(check(`<Input placeholder={t("name")} />`)).toHaveLength(1);
  // An id no label points at.
  expect(check(`<div><Label htmlFor="a">{t("a")}</Label><Input id="b" /></div>`)).toHaveLength(1);

  expect(check(`<div><Label htmlFor="a">{t("a")}</Label><Input id="a" /></div>`)).toEqual([]);
  expect(check(`<div><Label htmlFor={id}>{t("a")}</Label><Input id={id} /></div>`)).toEqual([]);
  expect(check(`<label>{t("a")}<input type="checkbox" /></label>`)).toEqual([]);
  expect(check(`<Slider aria-label={t("a")} />`)).toEqual([]);
  expect(check(`<input type="hidden" />`)).toEqual([]);
});

test("no field ships without an accessible name", () => {
  const files = ["app", "components", "plugins"].flatMap((d) => tsxFiles(join(SRC, d)));
  expect(files.length).toBeGreaterThan(400);
  const unnamed = files
    .filter((f) => !relative(SRC, f).startsWith("app/dev/"))
    .flatMap((f) => unnamedFields(f, readFileSync(f, "utf8")));
  expect(unnamed).toEqual([]);
});
