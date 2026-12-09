/**
 * A percentage in the locale's own style ("64%" in en, "64 %" with a no-break
 * space in de, fr): one formatter for every screen that writes one, so the
 * energy line and the cars line cannot disagree. `value` is 0-100.
 */
export function formatPercent(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(value / 100);
}
