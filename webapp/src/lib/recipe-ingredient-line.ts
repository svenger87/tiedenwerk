/**
 * The edit form's ingredient lines: one line of text per ingredient
 * ("1,5 kg Kartoffeln, festkochend"), read by the importer's parser
 * (lib/recipe-import.ts parseIngredient), so "1,5", "½" and "1/2" mean the
 * same thing in the form as in an import.
 *
 * The form used to have four fields per ingredient and saved by deleting
 * every ingredient and inserting what the fields held. That ran parseFloat
 * over the amount ("1,5 kg" became 1 kg, "½ TL" nothing at all), and lost
 * what the form never showed: ingredient groups, shopping categories, and
 * every row's id. `planIngredientSave` writes only the lines that changed;
 * a line that reads as it was loaded keeps its row exactly as it was.
 */

import { canonicalUnit, parseIngredient } from "@/lib/recipe-import";
import { formatEditableAmount } from "@/lib/recipe-amount";

export interface IngredientRow {
  id: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  notes: string | null;
  group_name: string | null;
  category: string | null;
  sort_order: number | null;
}

export interface ParsedLine {
  name: string;
  quantity: number | null;
  unit: string | null;
  notes: string | null;
}

/** A stored ingredient as one editable line. */
export function ingredientToLine(
  row: Pick<IngredientRow, "name" | "quantity" | "unit" | "notes">,
  locale: string | undefined,
): string {
  const parts: string[] = [];
  if (row.quantity !== null && row.quantity !== undefined && Number.isFinite(row.quantity) && row.quantity > 0) {
    parts.push(formatEditableAmount(row.quantity, locale));
  }
  if (row.unit) parts.push(row.unit);
  parts.push(row.name);
  const line = parts.join(" ").trim();
  return row.notes ? `${line}, ${row.notes}` : line;
}

/**
 * A line as an ingredient. The hints are the row's values before the edit:
 * - `unitHint`: a unit the parser does not know ("3 Kugeln Eis") stays a
 *   unit instead of becoming part of the name, and a known one keeps its
 *   stored spelling ("Zehen" is not rewritten to "Zehe").
 * - `notesHint`: a note of 50 characters or more, which the parser would
 *   read as part of the name, stays the note.
 */
export function lineToIngredient(line: string, unitHint?: string | null, notesHint?: string | null): ParsedLine {
  let text = line;
  let longNote: string | null = null;
  if (notesHint && notesHint.length >= 50 && text.trimEnd().endsWith(`, ${notesHint}`)) {
    longNote = notesHint;
    text = text.trimEnd().slice(0, -(notesHint.length + 2));
  }
  let parsed = parseIngredient(text);
  if (longNote) parsed = { ...parsed, notes: parsed.notes ? `${parsed.notes}, ${longNote}` : longNote };
  if (!unitHint) return parsed;
  if (!parsed.unit && parsed.name.toLowerCase().startsWith(`${unitHint.toLowerCase()} `)) {
    return { ...parsed, unit: unitHint, name: parsed.name.slice(unitHint.length).trim() };
  }
  if (parsed.unit && parsed.unit !== unitHint && canonicalUnit(unitHint) === parsed.unit) {
    return { ...parsed, unit: unitHint };
  }
  return parsed;
}

/** One line in the form. `id` is the row it was loaded from; none for a new line. */
export interface EditorLine {
  id?: string;
  line: string;
  group: string | null;
}

export interface IngredientSavePlan {
  /** New rows, without recipe_id. */
  inserts: Omit<IngredientRow, "id">[];
  /** Rows whose fields changed: only the changed columns. */
  updates: { id: string; patch: Partial<Omit<IngredientRow, "id">> }[];
  deletes: string[];
  /** Nothing to write at all. */
  unchanged: boolean;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * What saving the form has to write, compared with the rows it was loaded
 * from. Empty lines are dropped. Order is the order of the lines.
 */
export function planIngredientSave(
  original: IngredientRow[],
  lines: EditorLine[],
  locale: string | undefined,
): IngredientSavePlan {
  const byId = new Map(original.map((row) => [row.id, row]));
  const kept = new Set<string>();
  const plan: IngredientSavePlan = { inserts: [], updates: [], deletes: [], unchanged: true };

  // Same rows in the same order: their sort_order stays as stored, whatever
  // numbering it uses. Otherwise the lines are numbered from 0.
  const filled = lines.filter((entry) => entry.line.trim());
  const storedOrder = [...original].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)).map((r) => r.id);
  const sameShape =
    filled.length === storedOrder.length && filled.every((entry, i) => entry.id === storedOrder[i]);

  let order = 0;
  for (const entry of filled) {
    const text = entry.line.trim();
    const before = entry.id ? byId.get(entry.id) : undefined;
    const sortOrder = sameShape && before ? before.sort_order : order;
    order++;

    if (!before || kept.has(before.id)) {
      const parsed = lineToIngredient(text);
      plan.inserts.push({ ...parsed, group_name: entry.group, category: null, sort_order: sortOrder });
      continue;
    }
    kept.add(before.id);

    let next: Omit<IngredientRow, "id">;
    if (text === ingredientToLine(before, locale).trim()) {
      next = { ...before, group_name: entry.group, sort_order: sortOrder };
    } else {
      const parsed = lineToIngredient(text, before.unit, before.notes);
      next = {
        ...parsed,
        group_name: entry.group,
        // The shopping category belongs to the thing, not the line: kept
        // while it is still the same ingredient.
        category: sameName(parsed.name, before.name) ? before.category : null,
        sort_order: sortOrder,
      };
    }
    const patch: Partial<Omit<IngredientRow, "id">> = {};
    for (const key of ["name", "quantity", "unit", "notes", "group_name", "category", "sort_order"] as const) {
      if ((next[key] ?? null) !== (before[key] ?? null)) (patch as Record<string, unknown>)[key] = next[key] ?? null;
    }
    if (Object.keys(patch).length > 0) plan.updates.push({ id: before.id, patch });
  }

  for (const row of original) if (!kept.has(row.id)) plan.deletes.push(row.id);
  plan.unchanged = plan.inserts.length === 0 && plan.updates.length === 0 && plan.deletes.length === 0;
  return plan;
}

/** The editor's lines for stored rows, in their order. */
export function linesFromRows(rows: IngredientRow[], locale: string | undefined): EditorLine[] {
  return [...rows]
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((row) => ({ id: row.id, line: ingredientToLine(row, locale), group: row.group_name }));
}

/**
 * Rows grouped for display, in order: consecutive rows with the same
 * group_name form one group. A recipe without groups is one group, `null`.
 */
export function groupIngredients<T extends { group_name: string | null; sort_order: number | null }>(
  rows: T[],
): { group: string | null; items: T[] }[] {
  const sorted = [...rows].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  const groups: { group: string | null; items: T[] }[] = [];
  for (const row of sorted) {
    const name = row.group_name?.trim() || null;
    const last = groups[groups.length - 1];
    if (last && last.group === name) last.items.push(row);
    else groups.push({ group: name, items: [row] });
  }
  return groups;
}
