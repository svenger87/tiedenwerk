import { createScreenHold } from "@/lib/screen-hold";

/**
 * "Somebody is cooking from this screen": the same hold a Diashow takes
 * (lib/slideshow-hold.ts). Hands in the dough send no touch, so the
 * screensaver covered the recipe after two minutes and a wall screen went
 * back to Home after ten.
 *
 * Unlike a Diashow, a recipe is easily left open after the meal. The hold
 * therefore ends after COOKING_HOLD_MS without a touch, and the screen goes
 * idle as usual; the next touch takes it again.
 */
const cooking = createScreenHold();

export const cookingHeld = cooking.held;
export const subscribeCookingHold = cooking.subscribe;

/** Longer than a roast is left alone, shorter than an evening. */
export const COOKING_HOLD_MS = 3 * 60 * 60 * 1000;

const TOUCHES = ["pointerdown", "keydown", "touchstart", "wheel"];

/** Holds while the cooking view is open; call the returned function when it closes. */
export function holdWhileCooking(target: EventTarget, afterMs: number = COOKING_HOLD_MS): () => void {
  let release: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const letGo = () => {
    clearTimeout(timer);
    release?.();
    release = null;
  };
  const touched = () => {
    clearTimeout(timer);
    release ??= cooking.hold();
    timer = setTimeout(letGo, afterMs);
  };

  for (const event of TOUCHES) target.addEventListener(event, touched, { passive: true });
  touched();

  return () => {
    for (const event of TOUCHES) target.removeEventListener(event, touched);
    letGo();
  };
}
