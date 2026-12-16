import {
  synchronizeAccount,
  waitForAccountSynchronization,
} from "./cloudSyncCoordinator";
import { usePersistenceStatus } from "./usePersistenceStatus";

export type AccountSyncState = "pending" | "syncing" | "synced" | "error";

export function startAccountSynchronization(
  userId: string,
  onState: (state: AccountSyncState) => void
) {
  const controller = new AbortController();
  let active = true;
  let syncInProgress = false;
  let syncNeeded = false;

  function localWritesSettled() {
    const { status, pendingWrites } = usePersistenceStatus.getState();
    return status === "ok" && pendingWrites === 0;
  }

  window.addEventListener("online", requestSync);

  function requestSync() {
    if (!active) return;

    syncNeeded = true;
    onState("pending");

    if (!syncInProgress && localWritesSettled()) {
      void synchronize();
    }
  }

  async function synchronize() {
    syncInProgress = true;

    try {
      await waitForAccountSynchronization();

      while (active && syncNeeded && localWritesSettled()) {
        syncNeeded = false;
        onState("syncing");

        await synchronizeAccount(userId, controller.signal);
      }

      if (active && !syncNeeded && localWritesSettled()) {
        onState("synced");
      }
    } catch (error) {
      if (active) {
        syncNeeded = false;
        console.error("Could not synchronize account tasks.", error);
        onState("error");
      }
    } finally {
      syncInProgress = false;

      if (active && syncNeeded && localWritesSettled()) {
        void synchronize();
      }
    }
  }

  const unsubscribe = usePersistenceStatus.subscribe((current, previous) => {
    const writesChanged = current.pendingWrites !== previous.pendingWrites;
    const statusChanged = current.status !== previous.status;

    if (writesChanged || statusChanged) {
      requestSync();
    }
  });

  requestSync();

  return {
    retry: requestSync,
    stop() {
      active = false;
      controller.abort();
      unsubscribe();
      window.removeEventListener("online", requestSync);
    },
  };
}
