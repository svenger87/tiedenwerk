/**
 * The parts of the shell that are fetched later (src/components/on-demand.tsx),
 * in a spec that renders them with `require`: the runner cannot follow an
 * `import()` of a .tsx file, so the real component is put in its place.
 * Call it before requiring the component under test, after clearing the
 * module cache.
 */
export function detailSheetAtOnce(): void {
  const onDemand = require("../../src/components/on-demand") as { EntityDetailSheet: unknown };
  const { EntityDetailSheet } = require("../../src/components/home-assistant/entity-detail-sheet");
  onDemand.EntityDetailSheet = EntityDetailSheet;
}

/** The same for the number pad before something opens. */
export function openingPadAtOnce(): void {
  const onDemand = require("../../src/components/on-demand") as { OpeningPinDialog: unknown };
  const { OpeningPinDialog } = require("../../src/components/home-assistant/opening-pin-dialog");
  onDemand.OpeningPinDialog = OpeningPinDialog;
}
