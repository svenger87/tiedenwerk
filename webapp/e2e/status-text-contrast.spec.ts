import { test, expect } from "@playwright/test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/**
 * Green, amber and blue text a household can read. --success, --warning and
 * --info are fills: as text on a light card they measure 3.5, 2.7 and 3.4:1.
 * Their -strong companions are the text colours. Two halves: the -strong
 * tokens clear 4.5:1 wherever such text sits, in every palette, and nothing
 * but an icon wears the weak ones. No stack.
 */
const SRC = join(__dirname, "..", "src");
const css = readFileSync(join(SRC, "app", "globals.css"), "utf8");

/** The custom properties of the first rule with exactly this selector. */
function tokens(selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, `${selector} is defined in globals.css`).not.toBeNull();
  return Object.fromEntries([...match![2].matchAll(/--([a-z-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

type Rgb = [number, number, number];
function rgb(hsl: string): Rgb {
  const [h, s, l] = hsl.replace(/%/g, "").split(/\s+/).map(Number);
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}
const over = (top: Rgb, bottom: Rgb, alpha: number) => top.map((c, i) => c * alpha + bottom[i] * (1 - alpha)) as Rgb;
const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]: Rgb) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("the -strong status colours clear 4.5:1 as text in every palette, light and dark", () => {
  const failures: string[] = [];
  for (const mode of ["light", "dark"]) {
    // Sand is the base: no palette class.
    for (const palette of ["sand", "salbei", "warmgrey", "graphite", "tiedenwerk"]) {
      const own = palette === "sand" ? "" : `.palette-${palette}`;
      const t = {
        ...tokens(":root"),
        ...(own ? tokens(own) : {}),
        ...(mode === "dark" ? { ...tokens(".dark"), ...(own ? tokens(`.dark${own}`) : {}) } : {}),
      };
      for (const status of ["success", "warning", "info", "destructive"]) {
        const text = rgb(t[`${status}-strong`]);
        const surfaces: Record<string, Rgb> = {
          card: rgb(t.card),
          background: rgb(t.background),
          muted: rgb(t.muted),
          // The tinted chips: 10-16% of the fill, on a card or on the page itself.
          "chip on a card": over(rgb(t[status]), rgb(t.card), 0.16),
          "chip on the page": over(rgb(t[status]), rgb(t.background), 0.15),
        };
        for (const [name, surface] of Object.entries(surfaces)) {
          const ratio = contrast(text, surface);
          if (ratio < 4.5) failures.push(`${mode} ${palette}: ${status}-strong on ${name} ${ratio.toFixed(2)}`);
        }
      }
    }
  }
  expect(failures).toEqual([]);
});

/** Drawn on the screensaver's own dark panels whatever the theme, where the light theme's -strong would be the unreadable one. */
const ON_DARK_PANELS = new Set(["components/screensaver.tsx", "components/screensaver-rows.tsx"]);

/**
 * The status fills, and Tailwind's own ambers and greens in the shades that
 * fail on a light card (400-600 measure 1.5-3.8:1). A `dark:` one is for dark
 * surfaces, where they pass. And the muted text colour thinned out further
 * (3.1:1 at 70%); below 50% only the dash of an empty day wears it.
 */
const WEAK = /(?<![\w:-])text-(?:muted-foreground\/[5-9]\d|(?:success|warning|info)(?![\w-])|(?:amber|yellow|orange|lime|green|emerald)-(?:200|300|400|500|600)\b)/;

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return tsFiles(full);
    return /\.tsx?$/.test(entry) ? [full] : [];
  });
}

/** An icon draws a mark, not text (3:1): a self-closing element's own class, or a class map's `icon` entry. */
function isForAnIcon(node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isPropertyAssignment(n) && n.name.getText() === "icon") return true;
    if (ts.isJsxAttribute(n)) return ts.isJsxSelfClosingElement(n.parent.parent);
    if (ts.isJsxElement(n)) return false;
  }
  return false;
}

function weakText(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if ((ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && WEAK.test(n.text) && !isForAnIcon(n)) {
      const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      out.push(`${relative(SRC, file)}:${line} ${WEAK.exec(n.text)![0]}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

test("the scanner tells text from an icon", () => {
  const check = (jsx: string) => weakText(join(SRC, "x.tsx"), `const a = (${jsx});`);
  expect(check(`<p className="text-xs text-success">{x}</p>`)).toHaveLength(1);
  expect(check(`<p className={\`a \${on ? "text-warning" : "b"}\`}>{x}</p>`)).toHaveLength(1);
  expect(check(`<Badge className="bg-emerald-500/15 text-emerald-400">{x}</Badge>`)).toHaveLength(1);
  expect(weakText(join(SRC, "x.ts"), `const tone = { good: "text-success" };`)).toHaveLength(1);
  expect(check(`<p className="text-2xs text-muted-foreground/60">{x}</p>`)).toHaveLength(1);
  expect(check(`<Check className="size-4 text-success" />`)).toEqual([]);
  expect(check(`<p className="text-success-strong bg-success/10">{x}</p>`)).toEqual([]);
  expect(check(`<p className="text-amber-700 dark:text-amber-400">{x}</p>`)).toEqual([]);
});

test("no text wears a status fill or a thinned-out grey as its colour", () => {
  const files = ["app", "components", "plugins", "lib"].flatMap((d) => tsFiles(join(SRC, d)));
  expect(files.length).toBeGreaterThan(400);
  const found = files.filter((f) => !ON_DARK_PANELS.has(relative(SRC, f))).flatMap((f) => weakText(f, readFileSync(f, "utf8")));
  expect(found).toEqual([]);
});
