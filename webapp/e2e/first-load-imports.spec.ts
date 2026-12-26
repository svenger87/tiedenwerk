import { test, expect } from "@playwright/test";
import { reach } from "./helpers/import-graph";

/**
 * What the root layout imports is on every page: the join screen, a phone in
 * the supermarket, a Raspberry Pi on the wall. One static import of the
 * detail sheet once put two charting libraries there. The build's real sizes
 * are checked in CI (scripts/ci/check-first-load-js.mjs); this names the
 * import that did it, without a build.
 */
const chainOf = (entry: string, name: string) => reach(entry).chain(name)?.join("\n  > ") ?? null;

/** Large, and only for the pages that draw with them. */
const NOT_IN_THE_SHELL = [
  "recharts",
  "lightweight-charts",
  "react-grid-layout",
  // Fetched after the first load: components/on-demand.tsx.
  "src/components/screensaver.tsx",
  "src/components/camera-takeover.tsx",
  "src/components/assistant-action-prompt.tsx",
  "src/components/home-assistant/entity-detail-sheet.tsx",
];

test.describe("what every page imports", () => {
  for (const name of NOT_IN_THE_SHELL) {
    test(`the root layout does not import ${name}`, () => {
      expect(chainOf("src/app/layout.tsx", name)).toBeNull();
    });
  }

  test("Home draws no charts, so it does not import a charting library", () => {
    for (const name of ["recharts", "lightweight-charts"]) expect(chainOf("src/app/page.tsx", name)).toBeNull();
  });

  test("the alarm banner and the ringing timer are in the first load, not fetched when they go off", () => {
    const { files } = reach("src/app/layout.tsx");
    expect(files).toContain("src/components/home-assistant/safety-banner.tsx");
    expect(files).toContain("src/components/timer-alarm.tsx");
  });

  test("the check sees an import that is there", () => {
    expect(chainOf("src/app/home-automation/page.tsx", "recharts")).toContain("mini-chart.tsx");
    expect(reach("src/app/layout.tsx", { dynamic: true }).files).toContain("src/components/screensaver.tsx");
  });

  test("the Google crons load the Google client only for a family that has connected Google", () => {
    for (const route of ["google-sync", "google-contacts"]) {
      expect(chainOf(`src/app/api/cron/${route}/route.ts`, "@googleapis/calendar"), route).toBeNull();
    }
    // The package with every Google API in it.
    for (const file of ["src/lib/google-apis.ts", "src/app/api/mcp/route.ts"]) expect(reach(file, { dynamic: true }).packages).not.toContain("googleapis");
  });
});
