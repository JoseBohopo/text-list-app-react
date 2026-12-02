import { create } from "zustand";

type PersistenceStatus =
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
