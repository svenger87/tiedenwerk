/**
 * "A Diashow is running on this screen": a hold on the screensaver and on a
 * wall screen's walk back to Home (providers.tsx).
 *
 * A running Diashow sends no touch or key, so the idle timer took it for an
 * empty room: the screensaver covered it after its timeout, and a kiosk went
 * back to Home after ten minutes. The viewer takes a hold while it plays and
 * lets go when it stops, closes or unmounts. A count, not a flag, so two
 * holders cannot release each other's.
 */

let holds = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Takes a hold; call the returned function once to let go (a second call does nothing). */
export function holdForSlideshow(): () => void {
  holds++;
  emit();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds = Math.max(0, holds - 1);
    emit();
  };
}

export function slideshowHeld(): boolean {
  return holds > 0;
}

export function subscribeSlideshowHold(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
