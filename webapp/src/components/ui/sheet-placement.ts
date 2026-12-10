/*
  Where a sheet is drawn. Positioning only: it stays a Radix Dialog
  everywhere, so the focus trap, Escape and the close button are the same.

  - A phone (below `sm`): a bottom sheet, the full width, rising from the
    bottom edge, where a thumb is.
  - Everything else: the centred dialog.

  Until 2026-12-10 wide landscape screens got a panel docked to the right
  edge (the Home Assistant device sheet first, then the redesigned page
  sheets); the owner found the centred dialogs better, and
  e2e/rewards-redesign.spec.ts keeps it that way.

  Written out in full rather than assembled, because Tailwind only generates
  the classes it finds whole in the source.
*/
export const BOTTOM_SHEET = [
  "max-sm:left-0 max-sm:top-auto max-sm:bottom-0 max-sm:w-full max-sm:max-w-none",
  "max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:rounded-t-2xl",
  // The home indicator's inset as the app's other dialogs read it (--modal-safe-bottom, globals.css), else the browser's.
  "max-sm:border-x-0 max-sm:border-b-0 max-sm:pb-[var(--modal-safe-bottom,env(safe-area-inset-bottom,0px))]",
  "max-sm:data-[state=open]:slide-in-from-left-0 max-sm:data-[state=open]:slide-in-from-bottom-full",
  "max-sm:data-[state=closed]:slide-out-to-left-0 max-sm:data-[state=closed]:slide-out-to-bottom-full",
].join(" ");
