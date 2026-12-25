import { create } from "zustand";

export type RealtimeStatus = "connecting" | "connected" | "disconnected";

interface RealtimeStatusState {
  status: RealtimeStatus;
  setStatus: (status: RealtimeStatus) => void;
  /** The build the server says it runs (lib/build-id.ts); null until it has. */
  serverBuild: string | null;
  setServerBuild: (id: string) => void;
}

export const useRealtimeStatusStore = create<RealtimeStatusState>((set) => ({
  status: "connecting",
  setStatus: (status) => set({ status }),
  serverBuild: null,
  setServerBuild: (serverBuild) => set({ serverBuild }),
}));
