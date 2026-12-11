/**
 * One type scale for the app's pages, one entry per role.
 *
 * Taken from the Home Assistant surfaces (/home-automation, /energy,
 * /vehicles), which the owner approved as the bar: their room names are
 * `section`, their tiles' names `rowTitle` and the line under a tile `meta`.
 * The page title and subtitle live in `PageHeader`, sheet titles and field
 * labels in `DialogTitle` / `SheetTitle` / `Label`, buttons in `Button`'s
 * sizes, chips in `Badge`; those are not repeated here.
 *
 * The same sizes on every screen, the kitchen wall (1080x1920) included: no
 * `wall-portrait:`, kiosk or portrait-media size steps on top of these
 * (owner, 2026-12-10). `e2e/type-scale.spec.ts` holds the in-scope pages to
 * this.
 */
export const TYPE = {
  /** The page's name: `PageHeader`'s, and a detail page's own heading where it has no PageHeader. 24px / 300, display face. */
  pageTitle: "font-display text-2xl font-light",
  /** The line under the page title. 14px / 400. */
  pageSubtitle: "text-sm text-muted-foreground",
  /** A section or group of a page: "Heute", a day, a month, a room, a shopping aisle. 18px / 500, display face. */
  section: "font-display text-lg font-medium",
  /**
   * A small label above or inside a section, never in place of one: a month
   * inside "Later", a meal slot inside a day, an ingredient group, the wall's
   * "Now" column over its sections. 13px uppercase, on every screen (no step
   * up on wide or tall screens, unlike `.text-kiosk-label`).
   */
  label: "text-[0.8125rem] font-medium uppercase tracking-wide text-[hsl(var(--label-foreground))]",
  /** A heading inside a card or a sheet: "Verlauf (24 h)", "Batterie", "Geschenkideen". 14px / 500. */
  subheading: "text-sm font-medium",
  /** What a row or card is: the to-do, the article, the person, the event. 16px / 500. */
  rowTitle: "text-base font-medium",
  /** The quieter line under a row's title: time, person, count, quantity. 14px / 400. */
  meta: "text-sm text-muted-foreground",
  /** The title of a notice in the page (not connected, could not load): HA's banners. 16px / 600, display face. */
  notice: "font-display text-base font-semibold",
  /** A count beside a section heading. */
  count: "text-sm tabular-nums text-muted-foreground",
  /**
   * The day and meal names along the edges of a week grid (meals, the
   * calendar's month, the timetable's week). Seven columns on a tablet have no
   * room for `section`; these label a grid, not a part of the page. 14px / 500.
   */
  axis: "text-sm font-medium",
  /** A pill on a row (a person, a countdown, "Ganztägig"): `Badge`'s own size. 12px / 600. */
  chip: "text-xs font-semibold",
} as const;
