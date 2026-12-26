import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { RestoreLine } from "@/lib/backup/restore-report";

/**
 * What the restore on this device left out, until someone has read it. The
 * restore ends by joining the family, which leaves the join page at once, so
 * the report is kept here (for this tab, through a reload) and shown over
 * whatever page comes next (components/restore-report-dialog.tsx).
 */
interface RestoreReportState {
  lines: RestoreLine[];
  show: (lines: RestoreLine[]) => void;
  dismiss: () => void;
}

export const useRestoreReport = create<RestoreReportState>()(
  persist(
    (set) => ({
      lines: [],
      show: (lines) => set({ lines }),
      dismiss: () => set({ lines: [] }),
    }),
    { name: "restore-report", storage: createJSONStorage(() => sessionStorage), partialize: ({ lines }) => ({ lines }) },
  ),
);
