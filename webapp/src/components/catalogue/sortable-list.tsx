"use client";

import { useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { GripVertical } from "lucide-react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { cn } from "@/lib/utils";

/**
 * A list put in order by dragging each row's grip: a pointer, a finger, or
 * the keyboard (Space or Enter on the grip, arrows, Space or Enter again).
 *
 * `onReorder` gets the whole new order of this list and nothing else — the
 * reorder route refuses a partial list. While a returned promise is pending
 * the rows stay in the dropped order; once it settles `items` is what shows,
 * so a refused save (rolled back by the caller) goes back where it was.
 */
export function SortableList<T extends { id: string }>({
  items,
  onReorder,
  renderItem,
  label,
  itemName,
}: {
  items: T[];
  onReorder(ids: string[]): void | Promise<unknown>;
  /** One row; `handle` is the grip, placed wherever the row wants it. */
  renderItem(item: T, handle: ReactNode): ReactNode;
  /** What the list is, for a screen reader ("Kitchen", "Favourites"). */
  label: string;
  /** How a row is named on its grip and in what is read out. */
  itemName(item: T): string;
}) {
  const t = useTranslations("catalogue.reorder");
  // The dropped order, held only until the save is answered.
  const [pending, setPending] = useState<string[] | null>(null);

  const byId = new Map(items.map((item) => [item.id, item]));
  const shown =
    pending && pending.length === items.length && pending.every((id) => byId.has(id))
      ? pending.map((id) => byId.get(id)!)
      : items;
  const ids = shown.map((item) => item.id);

  const sensors = useSensors(
    // The grip is its own button, so a few pixels before a drag starts is
    // enough to let a tap on it (or a slip) stay a tap.
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const name = (id: UniqueIdentifier) => {
    const item = byId.get(String(id));
    return item ? itemName(item) : "";
  };
  const position = (id: UniqueIdentifier) => ids.indexOf(String(id)) + 1;
  const count = ids.length;

  // dnd-kit reports the row as over itself the moment it is picked up; saying
  // so would talk over "Picked up". Only a change of place is announced.
  const lastOver = useRef<UniqueIdentifier | null>(null);
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      lastOver.current = active.id;
      return t("pickedUp", { name: name(active.id), position: position(active.id), count });
    },
    onDragOver: ({ active, over }) => {
      if (!over || over.id === lastOver.current) return undefined;
      lastOver.current = over.id;
      return t("over", { name: name(active.id), position: position(over.id), count });
    },
    onDragEnd: ({ active, over }) =>
      t("dropped", { name: name(active.id), position: position(over?.id ?? active.id), count }),
    onDragCancel: ({ active }) => t("cancelled", { name: name(active.id) }),
  };

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    const next = arrayMove(ids, from, to);
    const result = onReorder(next);
    if (result && typeof (result as Promise<unknown>).finally === "function") {
      setPending(next);
      void (result as Promise<unknown>).catch(() => {}).finally(() => setPending(null));
    }
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={handleDragEnd}
      accessibility={{ announcements, screenReaderInstructions: { draggable: t("instructions") } }}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <div role="list" aria-label={label} className="flex flex-col gap-2">
          {shown.map((item) => (
            <SortableRow key={item.id} id={item.id} name={itemName(item)} list={label}>
              {(handle) => renderItem(item, handle)}
            </SortableRow>
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}

function SortableRow({
  id,
  name,
  list,
  children,
}: {
  id: string;
  name: string;
  /** The list's own name: a favourite has a grip under Favourites and another in its room. */
  list: string;
  children(handle: ReactNode): ReactNode;
}) {
  const t = useTranslations("catalogue.reorder");
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id, attributes: { roleDescription: t("roleDescription") } });

  const handle = (
    <button
      type="button"
      ref={setActivatorNodeRef}
      {...attributes}
      {...listeners}
      // A <button> already is one; dnd-kit's role="button" would only repeat it.
      role={undefined}
      aria-label={t("move", { name, list })}
      // touch-none: without it a finger's move scrolls the page, the browser
      // cancels the pointer, and the row drops back where it began.
      className="flex size-11 shrink-0 touch-none cursor-grab items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
    >
      <GripVertical className="size-5" aria-hidden="true" />
    </button>
  );

  return (
    <div
      ref={setNodeRef}
      role="listitem"
      data-sortable-item=""
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("relative", isDragging && "z-10 opacity-80 elev-lg")}
    >
      {children(handle)}
    </div>
  );
}
