"use client";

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
function ShortcutRow({
  kind,
  icon: Icon,
  title,
  children,
}: {
  kind: "favourites" | "scenes";
  icon: LucideIcon;
  title: string;
  children: ReactNode;
}) {
  const headingId = `ha-row-${kind}`;
  return (
    <section data-ha-row={kind} aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </span>
        <h2 id={headingId} className="font-display text-lg font-medium">
          {title}
        </h2>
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
}: {
  items: readonly CatalogueItem[];
  renderTile(item: CatalogueItem): ReactNode;
  /** The grid the tiles sit on, where it is not the room screen's (the Home menu's smaller tiles). */
  gridClassName?: string;
}) {
  const t = useTranslations("homeAutomation");
  if (items.length === 0) return null;
  return (
    <ShortcutRow kind="favourites" icon={Star} title={t("favourites")}>
      <div className={gridClassName}>{items.map(renderTile)}</div>
    </ShortcutRow>
  );
}

/** Every scene and script as a chip; they wrap onto further lines rather than scroll. */
export function ScenesRow({
  items,
  renderChip,
}: {
  items: readonly CatalogueEntityRow[];
  renderChip(item: CatalogueEntityRow): ReactNode;
}) {
  const t = useTranslations("homeAutomation");
  if (items.length === 0) return null;
  return (
    <ShortcutRow kind="scenes" icon={Sparkles} title={t("scenes")}>
      <div className="flex flex-wrap gap-2">{items.map(renderChip)}</div>
    </ShortcutRow>
  );
}
