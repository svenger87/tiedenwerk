"use client";

import { TYPE } from "@/components/type-scale";
import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Sparkles, Star, type LucideIcon } from "lucide-react";
import type { CatalogueEntityRow } from "@/lib/ha/room-rows";
import type { CatalogueItem } from "@/types/database";

/**
 * The two rows above the rooms on the room screen: the family's favourites as
 * the rooms' own tiles, then every scene and script as a run chip. Each is the
 * page's full width and is not drawn at all when it has nothing in it.
 *
 * The rows only lay out; the tiles and chips are the page's, so a favourite
 * and its tile in the room under it read and act through the same runner.
 */
/**
 * The level of a row's heading: the same as the rooms' headings beside it.
 * An `h2` on the room screen, under its `h1`; an `h3` in the Home menu, under
 * the menu's own title.
 */
type HeadingLevel = 2 | 3;

function ShortcutRow({
  kind,
  icon: Icon,
  title,
  headingLevel,
  children,
}: {
  kind: "favourites" | "scenes";
  icon: LucideIcon;
  title: string;
  headingLevel: HeadingLevel;
  children: ReactNode;
}) {
  const headingId = `ha-row-${kind}`;
  const Heading = headingLevel === 3 ? "h3" : "h2";
  return (
    <section data-ha-row={kind} aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </span>
        <Heading id={headingId} className={TYPE.section}>
          {title}
        </Heading>
      </div>
      {children}
    </section>
  );
}

/** The rooms' tile grid: 14rem a tile, as many across as the page has room for. */
const ROOM_TILE_GRID = "grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] items-start gap-4";

/** The favourites, in the family's order, as tiles on the rooms' own grid. */
export function FavouritesRow({
  items,
  renderTile,
  gridClassName = ROOM_TILE_GRID,
  headingLevel = 2,
}: {
  items: readonly CatalogueItem[];
  renderTile(item: CatalogueItem): ReactNode;
  /** The grid the tiles sit on, where it is not the room screen's (the Home menu's smaller tiles). */
  gridClassName?: string;
  headingLevel?: HeadingLevel;
}) {
  const t = useTranslations("homeAutomation");
  if (items.length === 0) return null;
  return (
    <ShortcutRow kind="favourites" icon={Star} title={t("favourites")} headingLevel={headingLevel}>
      <div className={gridClassName}>{items.map(renderTile)}</div>
    </ShortcutRow>
  );
}

/** Every scene and script as a chip; they wrap onto further lines rather than scroll. */
export function ScenesRow({
  items,
  renderChip,
  headingLevel = 2,
}: {
  items: readonly CatalogueEntityRow[];
  renderChip(item: CatalogueEntityRow): ReactNode;
  headingLevel?: HeadingLevel;
}) {
  const t = useTranslations("homeAutomation");
  if (items.length === 0) return null;
  return (
    <ShortcutRow kind="scenes" icon={Sparkles} title={t("scenes")} headingLevel={headingLevel}>
      <div className="flex flex-wrap gap-2">{items.map(renderChip)}</div>
    </ShortcutRow>
  );
}
