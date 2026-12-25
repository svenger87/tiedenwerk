import { useState } from "react";

function canTakeFocus(el: HTMLElement | null | undefined): el is HTMLElement {
  return !!el && el.isConnected && !el.matches(":disabled") && el.getClientRects().length > 0;
}

/** The page's main landmark, made focusable the way the skip link needs it. */
function mainLandmark(): HTMLElement | null {
  const main = document.getElementById("main-content") ?? document.querySelector("main");
  if (main && !main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
  return main;
}

/**
 * Puts focus back after the dialog closes. Radix only does this for a
 * dialog with its own trigger; every dialog opened from state (a menu item,
 * a row's button, another dialog) left focus on <body>, so the next Tab
 * started from the top of the page and a screen reader lost its place.
 *
 * In order: the given element, the control that had focus when the dialog
 * opened, the menu button of a menu item that opened it, and the main
 * landmark. A confirmed delete usually takes its own button with it a moment
 * later; when that happens while it holds focus, focus moves on to the main
 * landmark rather than falling to <body>.
 */
export function restoreFocus(candidates: Array<HTMLElement | null | undefined>) {
  const target = candidates.find(canTakeFocus) ?? mainLandmark();
  if (!target) return;
  target.focus({ preventScroll: true });
  if (target.tagName === "MAIN") return;
  const watch = new MutationObserver(() => {
    if (target.isConnected) return;
    watch.disconnect();
    if (!document.activeElement || document.activeElement === document.body) mainLandmark()?.focus({ preventScroll: true });
  });
  watch.observe(document.body, { childList: true, subtree: true });
  window.setTimeout(() => watch.disconnect(), 10_000);
}

/**
 * What a dialog was opened from, given what has focus while it opens: the
 * control itself and, for a menu item (gone once its menu closes), the
 * button of the menu it is in. Null for both when nothing had focus, as after
 * a mouse click in Safari.
 */
export function openerOf(active: Element | null): { opener: HTMLElement | null; menuButton: HTMLElement | null } {
  const opener = active instanceof HTMLElement && active !== document.body ? active : null;
  const menu = opener?.closest<HTMLElement>("[role=menu]");
  const menuButton = menu?.id ? document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(menu.id)}"]`) : null;
  return { opener, menuButton };
}

/**
 * `onCloseAutoFocus` for a dialog's content: focus goes back to what the
 * dialog was opened from (restoreFocus). Call it in a component that mounts
 * with the open dialog. The opener is read on its first render, because a
 * field with autoFocus has already taken focus by the time Radix's
 * onOpenAutoFocus would run.
 *
 * The dialog's own `onCloseAutoFocus` comes first and wins by calling
 * preventDefault. A page that has already moved focus itself, such as to the
 * next dialog, keeps it.
 */
export function useReturnFocus(own?: (event: Event) => void): (event: Event) => void {
  const [from] = useState(() => openerOf(typeof document === "undefined" ? null : document.activeElement));
  return (event) => {
    own?.(event);
    if (event.defaultPrevented || focusIsPlaced()) return;
    if (canTakeFocus(from.opener) || canTakeFocus(from.menuButton)) {
      event.preventDefault();
      restoreFocus([from.opener, from.menuButton]);
      return;
    }
    // Radix now focuses the dialog's own trigger, if it has one.
    queueMicrotask(() => {
      if (!focusIsPlaced()) restoreFocus([]);
    });
  };
}

function focusIsPlaced(): boolean {
  return !!document.activeElement && document.activeElement !== document.body;
}
