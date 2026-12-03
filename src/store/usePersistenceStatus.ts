import { create } from "zustand";

export type PersistenceStatus =
  "ok" | "read-error" | "write-error" | "conflict" | "sync-error";

interface PersistenceStatusStore {
  status: PersistenceStatus;
  pendingWrites: number;
  setStatus: (status: PersistenceStatus) => void;
  setPendingWrites: (pendingWrites: number) => void;
}

export const usePersistenceStatus = create<PersistenceStatusStore>((set) => ({
  status: "ok",
  pendingWrites: 0,
  setStatus: (status) => set({ status }),
  setPendingWrites: (pendingWrites) => set({ pendingWrites }),
}));

export function waitForPendingWrites(): Promise<PersistenceStatus> {
  const current = usePersistenceStatus.getState();

  if (current.pendingWrites === 0) {
    return Promise.resolve(current.status);
  }

  return new Promise((resolve) => {
    const unsubscribe = usePersistenceStatus.subscribe((state) => {
      if (state.pendingWrites !== 0) return;

      unsubscribe();
      resolve(state.status);
    });
  });
}
