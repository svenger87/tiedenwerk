import { useRef, useState } from "react";
import {
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragStartEvent,
  type DragEndEvent,
} from "@dnd-kit/core";
import type { useMealPlan } from "@/hooks";
import { dropSlot } from "@/lib/meal-plan";
import type { MealActions } from "./use-meal-actions";

/** Dragging a meal to another slot, in either view; the move gets an undo. */
export function useMealDrag({
  mealPlanData,
  actions,
}: {
  mealPlanData: ReturnType<typeof useMealPlan>["data"];
  actions: MealActions;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  // Read by the week swipe: a finger dragging a meal sideways is not a swipe.
  const draggingRef = useRef(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor),
  );

  const handleDragStart = (event: DragStartEvent) => {
    draggingRef.current = true;
    setActiveId(event.active.id as string);
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    setActiveId(null);
    // After the touchend that ended the drag has been seen by the swipe.
    setTimeout(() => {
      draggingRef.current = false;
    }, 0);
    const { active, over } = event;
    if (!over) return;
    const entries = mealPlanData?.entries ?? [];
    const entry = entries.find((e) => e.id === active.id);
    // A slot, or a meal card under the pointer: then that meal's slot.
    const target = dropSlot(String(over.id), entries.filter((e) => e.id !== active.id));
    if (!entry || !target) return;
    await actions.move(entry, target.date, target.mealType);
  };

  const isDragActive = activeId !== null;
  const activeEntry = activeId ? mealPlanData?.entries.find((e) => e.id === activeId) : null;

  return { sensors, handleDragStart, handleDragEnd, isDragActive, activeEntry, draggingRef };
}
