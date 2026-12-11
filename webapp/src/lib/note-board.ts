/**
 * The Notes board's rules, kept out of the components so they can be
 * tested without a browser: the order notes stand in (the page and both
 * Home widgets share it), what a search finds, which note the wall shows
 * after a change and what the toast says about it, what the note sheet
 * saves, and the colours a typed note's card wears in each theme.
 */
import { isDrawnNote, parseNoteStrokes, pinnedWallNote, type NoteRecordLike, type NoteStroke } from "./note";

export interface BoardNote extends NoteRecordLike {
  id: string;
  person_id?: string | null;
}

const createdStamp = (n: NoteRecordLike) => n.created_at ?? "";

/**
 * The order notes stand in on /notes and in both Home widgets: the note
 * on the wall first, then the other pinned notes, then the rest, each
 * group newest first by when it was written. A plain grid reads this in
 * rows, left to right, so "newest first" is true on the screen too.
 */
export function boardOrder<T extends BoardNote>(notes: readonly T[] | null | undefined): T[] {
  if (!notes) return [];
  const wallId = pinnedWallNote(notes)?.id ?? null;
  const rank = (n: T) => (n.id === wallId ? 0 : n.pinned ? 1 : 2);
  return [...notes].sort((a, b) => rank(a) - rank(b) || createdStamp(b).localeCompare(createdStamp(a)));
}

/**
 * Whether a note matches the search: its words, or the name of the person
 * who wrote it (so "Lena" finds Lena's drawings too, which have no words).
 */
export function noteMatches(
  note: BoardNote,
  query: string,
  people: readonly { id: string; name: string }[] | null | undefined,
): boolean {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return true;
  if ((note.content ?? "").toLocaleLowerCase().includes(q)) return true;
  const author = note.person_id ? people?.find((p) => p.id === note.person_id) : undefined;
  return !!author && author.name.toLocaleLowerCase().includes(q);
}

/**
 * A change to one note, as the wall sees it. Any write stamps the row's
 * updated_at (the update_notes_updated_at trigger), so an edit, a pin or a
 * new note makes that note the newest one for the wall pick. Moving a note
 * into the recycle bin and back does not stamp it (migration 130): a
 * restored note comes back with the updated_at it had.
 */
export type NoteChange =
  | { id: string; kind: "pin"; pinned: boolean }
  | { id: string; kind: "edit" }
  | { id: string; kind: "delete" }
  | { id: string; kind: "create"; note: BoardNote }
  | { id: string; kind: "restore"; note: BoardNote };

/** Later than any stamp the database writes, so a simulated write sorts newest. */
const JUST_NOW = "9999-12-31T23:59:59.999Z";

/** The notes as they will be once the change has landed. */
export function applyNoteChange<T extends BoardNote>(notes: readonly T[], change: NoteChange): BoardNote[] {
  if (change.kind === "create") return [...notes, { ...change.note, updated_at: JUST_NOW }];
  if (change.kind === "restore") return [...notes.filter((n) => n.id !== change.id), change.note];
  if (change.kind === "delete") return notes.filter((n) => n.id !== change.id);
  return notes.map((n) =>
    n.id !== change.id
      ? n
      : { ...n, updated_at: JUST_NOW, ...(change.kind === "pin" ? { pinned: change.pinned } : {}) },
  );
}

/**
 * What a change does to the wall, in the words a toast needs:
 * - "now-on-wall": the changed note is the wall's note now, and was not before;
 * - "replaced": the changed note left the wall and another pinned note took its place (`next`);
 * - "cleared": the changed note left the wall and nothing is pinned any more;
 * - null: the wall shows what it showed before.
 */
export type WallNotice =
  | { kind: "now-on-wall" }
  | { kind: "replaced"; next: BoardNote }
  | { kind: "cleared" }
  | null;

export function wallNotice(notes: readonly BoardNote[] | null | undefined, change: NoteChange): WallNotice {
  const list = notes ?? [];
  const before = pinnedWallNote(list)?.id ?? null;
  const afterNote = pinnedWallNote(applyNoteChange(list, change));
  const after = afterNote?.id ?? null;
  if (before === after) return null;
  if (after === change.id) return { kind: "now-on-wall" };
  if (before !== change.id) return null;
  return afterNote ? { kind: "replaced", next: afterNote } : { kind: "cleared" };
}

/** A few words of a note for a toast: its first line, shortened; null for a drawing. */
export function noteSnippet(note: NoteRecordLike, max = 40): string | null {
  if (isDrawnNote(note)) return null;
  const line = (note.content ?? "").trim().split("\n")[0].trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** What the note sheet holds while it is open. */
export interface NoteSheetFields {
  mode: "typed" | "drawn";
  text: string;
  strokes: NoteStroke[];
  /** The person who wrote it, or null for nobody. */
  personId: string | null;
  pinned: boolean;
}

export const EMPTY_NOTE_SHEET: NoteSheetFields = { mode: "typed", text: "", strokes: [], personId: null, pinned: false };

/** A note's fields as the sheet opens it for editing. */
export function sheetFieldsOf(note: BoardNote): NoteSheetFields {
  const drawn = isDrawnNote(note);
  return {
    mode: drawn ? "drawn" : "typed",
    text: drawn ? "" : note.content ?? "",
    strokes: drawn ? parseNoteStrokes(note.strokes) : [],
    personId: note.person_id ?? null,
    pinned: note.pinned === true,
  };
}

/** The row the sheet writes, in one write: words or ink, who wrote it, and the pin. */
export interface NoteSheetPayload {
  content: string;
  kind: "typed" | "drawn";
  strokes: NoteStroke[] | null;
  person_id: string | null;
  pinned: boolean;
}

/**
 * What Save writes, or null when there is nothing to save: an empty text,
 * or a sheet with no ink. The strokes go through parseNoteStrokes like
 * every store of them, and the pin travels in the same write, so a pin
 * can never point at a drawing that was not written.
 */
export function noteSheetPayload(f: NoteSheetFields): NoteSheetPayload | null {
  if (f.mode === "drawn") {
    const strokes = parseNoteStrokes(f.strokes);
    if (strokes.length === 0) return null;
    return { content: "", kind: "drawn", strokes, person_id: f.personId, pinned: f.pinned };
  }
  const content = f.text.trim();
  if (!content) return null;
  return { content, kind: "typed", strokes: null, person_id: f.personId, pinned: f.pinned };
}

/**
 * What an edit writes: only the fields that differ from the note as the
 * sheet opened it, or null when nothing did. A sheet left open on one
 * screen must not write back a pin, an author or words that another
 * screen changed meanwhile: a typo fix sends the words and nothing else.
 */
export type NoteSheetChanges = Partial<Pick<NoteSheetPayload, "content" | "strokes" | "person_id" | "pinned">>;

export function noteSheetChanges(initial: NoteSheetFields, current: NoteSheetFields): NoteSheetChanges | null {
  const now = noteSheetPayload(current);
  if (!now) return null;
  const before = noteSheetPayload(initial);
  const changes: NoteSheetChanges = {};
  if (!before || now.content !== before.content) changes.content = now.content;
  if (!before || JSON.stringify(now.strokes) !== JSON.stringify(before.strokes)) changes.strokes = now.strokes;
  if (current.personId !== initial.personId) changes.person_id = now.person_id;
  if (current.pinned !== initial.pinned) changes.pinned = now.pinned;
  return Object.keys(changes).length > 0 ? changes : null;
}

/** The wall-side meaning of an edit's changes: a pin when the pin moved, else a plain edit. */
export function noteEditChange(id: string, changes: NoteSheetChanges): NoteChange {
  return changes.pinned === undefined ? { id, kind: "edit" } : { id, kind: "pin", pinned: changes.pinned };
}

/**
 * The counts in the board's header, or null while there is nothing true to
 * count: before the notes have loaded, after a failed load, or on an empty
 * board (whose empty state says it better than "0 Notizen").
 */
export function boardCounts(
  notes: readonly Pick<BoardNote, "pinned">[] | null | undefined,
  loaded: boolean,
): { total: number; pinned: number } | null {
  if (!loaded || !notes || notes.length === 0) return null;
  return { total: notes.length, pinned: notes.filter((n) => n.pinned).length };
}

/** Whether closing the sheet would throw something away: words, ink, the person or the pin. */
export function noteSheetDirty(initial: NoteSheetFields, current: NoteSheetFields): boolean {
  if (current.personId !== initial.personId || current.pinned !== initial.pinned) return true;
  if (current.text.trim() !== initial.text.trim()) return true;
  return JSON.stringify(current.strokes) !== JSON.stringify(initial.strokes);
}

/** sRGB hex or hsl() as linear-light luminance, for the contrast checks below. */
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const sat = s / 100;
  const light = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = sat * Math.min(light, 1 - light);
  const f = (n: number) => light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}

export function relativeLuminance(hsl: { h: number; s: number; l: number }): number {
  const [r, g, b] = hslToRgb(hsl.h, hsl.s, hsl.l).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: { h: number; s: number; l: number }, b: { h: number; s: number; l: number }): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export interface NoteCardTone {
  /** Light theme: the card is a sheet of pale paper in the note's colour. */
  paperLight: { h: number; s: number; l: number };
  /** Both themes: the coloured edge along the card's top. */
  edgeLight: { h: number; s: number; l: number };
  /** Dark theme: the card stays the theme's card, and the colour is the bright edge alone. */
  edgeDark: { h: number; s: number; l: number };
}

/**
 * The soft hues a typed note can wear (HSL), as the board has always
 * had them: butter, peach, rose, sage, sky, lilac.
 */
export const NOTE_HUES: readonly { h: number; s: number; l: number }[] = [
  { h: 45, s: 70, l: 72 },
  { h: 18, s: 65, l: 74 },
  { h: 340, s: 55, l: 78 },
  { h: 90, s: 45, l: 72 },
  { h: 200, s: 55, l: 76 },
  { h: 280, s: 45, l: 80 },
];

/** djb2-style string hash, the one the board has always used, so a note keeps its colour. */
function hashId(id: string): number {
  let hash = 5381;
  for (let i = 0; i < id.length; i++) hash = (hash * 33) ^ id.charCodeAt(i);
  return hash >>> 0;
}

/**
 * The colours a typed note's card wears, picked from its id (there is no
 * colour column). In light mode a pale paper (lightness 94 %) under the
 * theme's own text, so the words and the grey meta line keep their
 * contrast; in dark mode the theme's card with a bright edge on top. The
 * old 45 % pastel over the dark page turned grey-brown; nothing here is
 * mixed with the page any more.
 */
export function noteCardTone(id: string): NoteCardTone {
  const hue = NOTE_HUES[hashId(id) % NOTE_HUES.length];
  return {
    paperLight: { h: hue.h, s: Math.min(hue.s + 10, 80), l: 94 },
    edgeLight: { h: hue.h, s: Math.min(hue.s + 10, 80), l: 62 },
    edgeDark: { h: hue.h, s: hue.s, l: 72 },
  };
}

export const hslCss = (c: { h: number; s: number; l: number }) => `hsl(${c.h} ${c.s}% ${c.l}%)`;
