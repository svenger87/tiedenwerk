/*
  Where a sheet is drawn: the Home Assistant detail sheet docks (DOCKED_PANEL); page sheets
  for new and edited items use BOTTOM_SHEET only and stay a centred dialog
  on wider screens (owner, 2026-12-10: the docked panel felt worse there). Positioning only: it stays a Radix Dialog
  everywhere, so the focus trap, Escape and the close button are the same.

  - A phone (below `sm`): a bottom sheet, the full width, rising from the
    bottom edge, where a thumb is.
  - A landscape screen at least 1280px wide (the 1920×1080 wall panel, a
    laptop): a panel docked to the right edge, 28rem wide and the screen's
    full height, so the room stays in view beside it instead of a box in the
    middle covering it.
  - Everything else (the 1080×1920 portrait panel, a tablet): the centred
    dialog, as before.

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
export const DOCKED_PANEL = [
  "[@media(min-width:1280px)_and_(orientation:landscape)]:left-auto",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:right-0",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:top-[var(--safety-banner-offset,0px)]",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:mt-0",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:h-[calc(100dvh-var(--safety-banner-offset,0px))]",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:max-h-[calc(100dvh-var(--safety-banner-offset,0px))]",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:w-[28rem]",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:max-w-[28rem]",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:translate-x-0",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:translate-y-0",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:content-start",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:rounded-none",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:border-y-0",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:border-r-0",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:data-[state=open]:zoom-in-100",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:data-[state=open]:slide-in-from-top-0",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:data-[state=open]:slide-in-from-right-full",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:data-[state=closed]:zoom-out-100",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:data-[state=closed]:slide-out-to-top-0",
  "[@media(min-width:1280px)_and_(orientation:landscape)]:data-[state=closed]:slide-out-to-right-full",
].join(" ");
/** The docked panel's backdrop: dimmed, so the page beside it stays readable. */
export const DOCKED_OVERLAY = "[@media(min-width:1280px)_and_(orientation:landscape)]:bg-black/30";
