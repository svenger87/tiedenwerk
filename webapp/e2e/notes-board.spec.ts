import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NOTE_BRUSH_SIZES, NOTE_COLORS, pinnedWallNote } from "../src/lib/note";
import {
  EMPTY_NOTE_SHEET,
  NOTE_HUES,
  boardOrder,
  contrastRatio,
  noteCardTone,
  noteMatches,
  boardCounts,
  noteEditChange,
  noteSheetChanges,
  noteSheetDirty,
  noteSheetPayload,
  noteSnippet,
  sheetFieldsOf,
  wallNotice,
  type BoardNote,
} from "../src/lib/note-board";

/**
 * The Notes board's rules (lib/note-board.ts): the order the page and both
 * Home widgets share, what search finds, which note the wall shows after a
 * change and what the toast must say about it, what the note sheet saves,
 * and the card colours in both themes. notes-page-ui.spec.ts drives the same
 * things in a browser.
 */

const SRC = join(__dirname, "..", "src");
const read = (...p: string[]) => readFileSync(join(SRC, ...p), "utf8");
const INK = [{ color: NOTE_COLORS[0], size: NOTE_BRUSH_SIZES[1], points: [{ x: 10, y: 20 }, { x: 30, y: 40 }] }];

const note = (id: string, over: Partial<BoardNote> = {}): BoardNote => ({
  id,
  kind: "typed",
  content: `note ${id}`,
  strokes: null,
  pinned: false,
  person_id: null,
  created_at: "2026-12-01T09:00:00.000Z",
  updated_at: "2026-12-01T09:00:00.000Z",
  ...over,
});

test.describe("the board's order", () => {
  test("the wall's note first, then the other pinned, then the rest, each newest first by when it was written", () => {
    const notes = [
      note("old", { created_at: "2026-11-01T00:00:00Z" }),
      note("new", { created_at: "2026-12-08T00:00:00Z" }),
      note("pinned-old", { pinned: true, created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z" }),
      // Written earlier than pinned-new but touched last: the wall's.
      note("wall", { pinned: true, created_at: "2026-09-01T00:00:00Z", updated_at: "2026-12-09T00:00:00Z" }),
      note("pinned-new", { pinned: true, created_at: "2026-12-05T00:00:00Z", updated_at: "2026-12-05T00:00:00Z" }),
      note("mid", { created_at: "2026-11-20T00:00:00Z" }),
    ];
    expect(boardOrder(notes).map((n) => n.id)).toEqual(["wall", "pinned-new", "pinned-old", "new", "mid", "old"]);
  });

  test("editing an unpinned note does not move it: the order is by when a note was written", () => {
    const notes = [
      note("a", { created_at: "2026-12-02T00:00:00Z", updated_at: "2026-12-09T00:00:00Z" }),
      note("b", { created_at: "2026-12-03T00:00:00Z" }),
    ];
    expect(boardOrder(notes).map((n) => n.id)).toEqual(["b", "a"]);
  });

  test("no notes yet is an empty board, not an error", () => {
    expect(boardOrder(undefined)).toEqual([]);
    expect(boardOrder(null)).toEqual([]);
  });

  test("the page and both Home widgets take their order from boardOrder", () => {
    expect(read("app", "notes", "page.tsx")).toContain("boardOrder(");
    expect(read("components", "widgets", "notes-widget.tsx")).toContain("boardOrder(");
    expect(read("components", "layouts", "home-widgets", "notes.tsx")).toContain("boardOrder(");
  });
});

test.describe("search", () => {
  const people = [{ id: "p-lena", name: "Lena" }];
  test("finds a note by its words, ignoring case", () => {
    expect(noteMatches(note("a", { content: "Oma kommt Samstag" }), "oma", people)).toBe(true);
    expect(noteMatches(note("a", { content: "Oma kommt Samstag" }), "Opa", people)).toBe(false);
  });
  test("finds a note by the person who wrote it, drawings too", () => {
    expect(noteMatches(note("a", { content: "Katze gefüttert", person_id: "p-lena" }), "lena", people)).toBe(true);
    expect(noteMatches(note("d", { kind: "drawn", content: "", strokes: INK, person_id: "p-lena" }), "Lena", people)).toBe(true);
    expect(noteMatches(note("d", { kind: "drawn", content: "", strokes: INK, person_id: null }), "Lena", people)).toBe(false);
  });
  test("an empty search keeps everything", () => {
    expect(noteMatches(note("a"), "   ", people)).toBe(true);
  });
});

test.describe("the wall after a change", () => {
  const wallNote = note("wall", { pinned: true, updated_at: "2026-12-09T10:00:00Z" });
  const otherPinned = note("other", { pinned: true, content: "WLAN-Gast: Name steht auf dem Router", updated_at: "2026-12-06T10:00:00Z" });
  const plain = note("plain");

  test("pinning a note puts it on the wall, and says so", () => {
    expect(wallNotice([wallNote, plain], { id: "plain", kind: "pin", pinned: true })).toEqual({ kind: "now-on-wall" });
  });

  test("taking the wall's note down brings the next pinned one up, and names it", () => {
    const notice = wallNotice([wallNote, otherPinned, plain], { id: "wall", kind: "pin", pinned: false });
    expect(notice?.kind).toBe("replaced");
    expect(notice && notice.kind === "replaced" && notice.next.id).toBe("other");
  });

  test("taking the last pinned note down clears the wall", () => {
    expect(wallNotice([wallNote, plain], { id: "wall", kind: "pin", pinned: false })).toEqual({ kind: "cleared" });
  });

  test("unpinning a note that was not on the wall changes nothing there", () => {
    expect(wallNotice([wallNote, otherPinned], { id: "other", kind: "pin", pinned: false })).toBeNull();
  });

  test("editing a pinned note that was not on the wall moves it there, and that is said, not silent", () => {
    expect(wallNotice([wallNote, otherPinned], { id: "other", kind: "edit" })).toEqual({ kind: "now-on-wall" });
  });

  test("editing the wall's own note, or an unpinned one, leaves the wall alone", () => {
    expect(wallNotice([wallNote, otherPinned], { id: "wall", kind: "edit" })).toBeNull();
    expect(wallNotice([wallNote, plain], { id: "plain", kind: "edit" })).toBeNull();
  });

  test("deleting the wall's note names the one that takes its place", () => {
    const notice = wallNotice([wallNote, otherPinned], { id: "wall", kind: "delete" });
    expect(notice && notice.kind === "replaced" && notice.next.id).toBe("other");
  });

  test("a new pinned note goes straight to the wall", () => {
    expect(wallNotice([wallNote], { id: "fresh", kind: "create", note: note("fresh", { pinned: true }) })).toEqual({ kind: "now-on-wall" });
    expect(wallNotice([wallNote], { id: "fresh", kind: "create", note: note("fresh") })).toBeNull();
  });

  test("undoing a delete brings the note back as it was: the wall is what it was before", () => {
    // The note on the wall is deleted and restored: it is the wall's again, and that is said.
    expect(wallNotice([otherPinned], { id: "wall", kind: "restore", note: wallNote })).toEqual({ kind: "now-on-wall" });
    // A pinned note that was not on the wall comes back with its own stamp (migration 130),
    // so it does not push the wall's note off.
    expect(wallNotice([wallNote], { id: "other", kind: "restore", note: otherPinned })).toBeNull();
  });

  test("the notice agrees with the pick Home and the screensaver make", () => {
    // After the undo of a ✕ (pin again), the pick is the same note as before.
    const after = [{ ...wallNote, pinned: true, updated_at: "2026-12-09T11:00:00Z" }, otherPinned];
    expect(pinnedWallNote(after)?.id).toBe("wall");
  });

  test("a toast snippet is the first line, shortened; a drawing has none", () => {
    expect(noteSnippet(note("a", { content: "Einkaufen\nMilch\nBrot" }))).toBe("Einkaufen");
    expect(noteSnippet(note("a", { content: "x".repeat(60) }))!.length).toBe(40);
    expect(noteSnippet(note("d", { kind: "drawn", content: "", strokes: INK }))).toBeNull();
  });
});

test.describe("the note sheet's save", () => {
  test("words are trimmed, and empty words save nothing", () => {
    expect(noteSheetPayload({ ...EMPTY_NOTE_SHEET, text: "  Milch  " })).toEqual({
      content: "Milch", kind: "typed", strokes: null, person_id: null, pinned: false,
    });
    expect(noteSheetPayload({ ...EMPTY_NOTE_SHEET, text: "   " })).toBeNull();
  });

  test("a drawing carries who drew it and its pin in the same write", () => {
    expect(noteSheetPayload({ ...EMPTY_NOTE_SHEET, mode: "drawn", strokes: INK, personId: "p-lena", pinned: true })).toEqual({
      content: "", kind: "drawn", strokes: INK, person_id: "p-lena", pinned: true,
    });
  });

  test("an empty sheet, or ink that is not ink, saves nothing", () => {
    expect(noteSheetPayload({ ...EMPTY_NOTE_SHEET, mode: "drawn" })).toBeNull();
    expect(noteSheetPayload({ ...EMPTY_NOTE_SHEET, mode: "drawn", strokes: [{ color: "#123456", size: 999, points: [] }] as never })).toBeNull();
  });

  test("a note opens with its own fields", () => {
    expect(sheetFieldsOf(note("d", { kind: "drawn", content: "", strokes: INK, person_id: "p", pinned: true }))).toEqual({
      mode: "drawn", text: "", strokes: INK, personId: "p", pinned: true,
    });
  });

  test("an edit writes only what was changed in the sheet", () => {
    const opened = sheetFieldsOf(note("a", { content: "Milch", pinned: true, person_id: "p-mama" }));
    expect(noteSheetChanges(opened, opened)).toBeNull();
    expect(noteSheetChanges(opened, { ...opened, text: "Milch " })).toBeNull();
    // A typo fix sends the words and nothing else: not the pin, not the author.
    expect(noteSheetChanges(opened, { ...opened, text: "Milch, Brot" })).toEqual({ content: "Milch, Brot" });
    expect(noteSheetChanges(opened, { ...opened, pinned: false })).toEqual({ pinned: false });
    expect(noteSheetChanges(opened, { ...opened, personId: null })).toEqual({ person_id: null });
    expect(noteSheetChanges(opened, { ...opened, text: "" })).toBeNull();
    const drawn = sheetFieldsOf(note("d", { kind: "drawn", content: "", strokes: INK }));
    const more = [...INK, { ...INK[0], points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] }];
    expect(noteSheetChanges(drawn, { ...drawn, strokes: more })).toEqual({ strokes: more });
  });

  test("an edit's wall notice is a pin only when the pin itself moved", () => {
    expect(noteEditChange("a", { content: "x" })).toEqual({ id: "a", kind: "edit" });
    expect(noteEditChange("a", { pinned: true, content: "x" })).toEqual({ id: "a", kind: "pin", pinned: true });
  });

  test("closing asks first only when something would be lost", () => {
    const opened = sheetFieldsOf(note("a", { content: "Milch" }));
    expect(noteSheetDirty(opened, opened)).toBe(false);
    expect(noteSheetDirty(opened, { ...opened, text: "Milch " })).toBe(false);
    expect(noteSheetDirty(opened, { ...opened, text: "Milch, Brot" })).toBe(true);
    expect(noteSheetDirty(opened, { ...opened, personId: "p" })).toBe(true);
    expect(noteSheetDirty(opened, { ...opened, pinned: true })).toBe(true);
    expect(noteSheetDirty(EMPTY_NOTE_SHEET, { ...EMPTY_NOTE_SHEET, mode: "drawn", strokes: INK })).toBe(true);
  });
});

test.describe("card colours", () => {
  const css = read("app", "globals.css");
  /** The body of the first rule whose selector is exactly `selector` (`:root`, `.dark`, `.palette-x`, `.dark.palette-x`). */
  function block(selector: string): string {
    const at = css.search(new RegExp(`(^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{`));
    if (at < 0) return "";
    const open = css.indexOf("{", at);
    return css.slice(open + 1, css.indexOf("}", open));
  }
  const variable = (body: string, name: string) =>
    body.match(new RegExp(`--${name}:\\s*([\\d.]+)\\s+([\\d.]+)%\\s+([\\d.]+)%`));
  /**
   * A theme variable as a palette sets it (`--name: H S% L%;`), falling back
   * to the base light (:root) or dark (.dark) block for what the palette
   * leaves alone. "sand" is the base itself.
   */
  function themeColour(palette: string, name: string, dark: boolean) {
    const own = palette === "sand" ? null : variable(block(dark ? `.dark.palette-${palette}` : `.palette-${palette}`), name);
    const m = own ?? variable(block(dark ? ".dark" : ":root"), name);
    if (!m) throw new Error(`--${name} not found for ${palette}`);
    return { h: Number(m[1]), s: Number(m[2]), l: Number(m[3]) };
  }
  const PALETTES = ["sand", ...[...css.matchAll(/\n\s*\.palette-([a-z]+)\s*\{/g)].map((m) => m[1])];

  test("every neutral palette is checked, the default one included", () => {
    expect(PALETTES).toContain("tiedenwerk");
    expect(PALETTES.length).toBeGreaterThanOrEqual(4);
  });

  for (const palette of PALETTES) {
    test(`${palette}: every hue's light paper keeps the theme's text and grey meta line readable`, () => {
      const fg = themeColour(palette, "foreground", false);
      const muted = themeColour(palette, "muted-foreground", false);
      for (let i = 0; i < NOTE_HUES.length * 7; i++) {
        const tone = noteCardTone(`note-${i}`);
        expect(contrastRatio(fg, tone.paperLight)).toBeGreaterThanOrEqual(7);
        expect(contrastRatio(muted, tone.paperLight)).toBeGreaterThanOrEqual(4.5);
      }
    });

    test(`${palette}: in dark mode the colour is an edge that stands out from the theme's card`, () => {
      const card = themeColour(palette, "card", true);
      for (let i = 0; i < NOTE_HUES.length * 7; i++) {
        expect(contrastRatio(noteCardTone(`note-${i}`).edgeDark, card)).toBeGreaterThanOrEqual(3);
      }
    });
  }

  test("a note keeps its colour: the tone is a function of its id", () => {
    expect(noteCardTone("a0de00bb-0000-4000-8000-000000000001")).toEqual(noteCardTone("a0de00bb-0000-4000-8000-000000000001"));
  });

  test("no tilt and no column masonry: a grid WebKit paints whole", () => {
    const page = read("app", "notes", "page.tsx");
    const card = read("components", "notes", "note-card.tsx");
    for (const src of [page, card]) {
      expect(src).not.toMatch(/\bcolumns-\d/);
      expect(src).not.toContain("rotate(");
      expect(src).not.toContain("break-inside-avoid");
    }
    expect(page).toContain("grid-cols-");
    // Long words and links wrap inside the card.
    expect(card).toContain("[overflow-wrap:anywhere]");
  });
});

test.describe("what the page and the widgets promise", () => {
  test("the header counts nothing until the notes have loaded, and nothing on an empty board", () => {
    expect(boardCounts(undefined, false)).toBeNull();
    expect(boardCounts([], true)).toBeNull();
    expect(boardCounts([{ pinned: true }, { pinned: false }], false)).toBeNull();
    expect(boardCounts([{ pinned: true }, { pinned: false }, { pinned: null }], true)).toEqual({ total: 3, pinned: 1 });
    const page = read("app", "notes", "page.tsx");
    expect(page).not.toContain("count: (notes || []).length");
    expect(page).toContain("boardCounts(");
  });

  test("a drawn note spans the whole row of the board (owner, 2026-12-09)", () => {
    const card = read("components", "notes", "note-card.tsx");
    expect(card).toMatch(/drawn \? "col-span-full"/);
  });

  test("delete asks first and then offers an undo, on the page and in both widgets", () => {
    const actions = read("components", "notes", "use-note-actions.tsx");
    expect(actions).toContain("ConfirmDestructive");
    expect(actions).toContain("showUndoToast");
    expect(actions).toContain("restoreFromBin");
    for (const file of [
      read("app", "notes", "page.tsx"),
      read("components", "widgets", "notes-widget.tsx"),
      read("components", "layouts", "home-widgets", "notes.tsx"),
    ]) {
      expect(file).toContain("useNoteActions");
      expect(file).toContain("NoteSheet");
    }
  });

  test("the wall's ✕ takes the note down with an undo, and says what comes next", () => {
    const card = read("components", "pinned-note-card.tsx");
    expect(card).toContain("useNoteActions");
    expect(card).toContain("takeOffWall");
    const actions = read("components", "notes", "use-note-actions.tsx");
    expect(actions).toContain("wallNotice(");
  });

  test("every pen colour and brush size has a name of its own", () => {
    const editor = read("components", "note-editor.tsx");
    expect(editor).not.toContain('aria-label={t("penColour")}\n');
    expect(editor).toMatch(/aria-label=\{t\(`penColours\.\$\{/);
    expect(editor).toMatch(/aria-label=\{t\(`brushSizes\.\$\{/);
  });
});
