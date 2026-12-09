/**
 * The specification Bring! keeps beside an item name, written from and read
 * back into a shopping row. Pure and browser-safe: the sync (lib/bring-sync.ts,
 * server only) and the shopping pages both use it.
 */

import { formatQuantity, parseQuantityText, type Quantity } from "@/lib/shopping-merge";

/**
 * The one text Bring! keeps beside an item name, written from a row:
 * the amount, then the note — "2 L, fettarm", "500 g", "vom Bäcker", "".
 */
export function bringSpecification(row: Quantity & { notes?: string | null }): string {
  const amount = formatQuantity(row);
  const note = (row.notes ?? "").replace(/\s+/g, " ").trim();
  return [amount, note].filter(Boolean).join(", ");
}

/**
 * A Bring! specification read back as amount and note. "2 L, fettarm" is
 * 2 L and the note "fettarm"; "1,5 kg" is one amount (the comma has no space
 * after it); anything that does not start with an amount is a note.
 */
export function parseBringSpecification(spec: string): Quantity & { notes: string | null } {
  const text = spec.replace(/\s+/g, " ").trim();
  if (!text) return { quantity: null, unit: null, notes: null };
  const cut = text.indexOf(", ");
  const head = cut >= 0 ? text.slice(0, cut) : text;
  const parsed = parseQuantityText(head);
  if (parsed.ok) {
    const note = cut >= 0 ? text.slice(cut + 2).trim() : "";
    return { ...parsed.value, notes: note || null };
  }
  return { quantity: null, unit: null, notes: text };
}

/** A specification in one spelling, so "1kg" and "1 kg" are the same. */
export const canonicalSpec = (spec: string) => bringSpecification(parseBringSpecification(spec));
