import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AppHeader } from "./components/AppHeader";
import { AddItemModal } from "./components/AddItemModal/AddItemModal";
import { Button } from "./components/ui/Button/Button";

import { usePersistenceStatus } from "./store/usePersistenceStatus";
import { useListStore } from "./store/useListStore";

import { Toolbar } from "./components/Toolbar/Toolbar";
import { SearchFilter } from "./components/SearchFilter/SearchFilter";
import { ItemList } from "./components/ItemList/ItemList";
import styles from "./App.module.css";
import type { AccountSyncState } from "./store/accountSyncController";
interface AppProps {
  readonly account?: ReactNode;
}

type StatusMessageState = Exclude<AccountSyncState, "error">;

const SYNC_MESSAGES: Record<StatusMessageState, string> = {
  pending: "Waiting to sync",
  syncing: "Syncing with your account",
  synced: "Synced with your account",
};

function getSyncState(
  pendingWrites: number,
  sync?: { readonly state: AccountSyncState }
) {
  if (!sync) return undefined;
  return pendingWrites > 0 ? "pending" : sync.state;
}

export function AccountSyncStatus({
  sync,
}: {
  readonly sync?: {
    readonly state: AccountSyncState;
    readonly retry: () => void;
  };
}) {
  const persistenceStatus = usePersistenceStatus((state) => state.status);
  const pendingWrites = usePersistenceStatus((state) => state.pendingWrites);

  if (persistenceStatus !== "ok") return null;

  const state = getSyncState(pendingWrites, sync);

  return (
    <div className={styles.savingStatus}>
      <div className={styles.localStatus}>
        {pendingWrites > 0 ? "Saving changes..." : "Saved on this device."}
      </div>

      {state === "error" && sync ? (
        <div className={styles.syncError} role="alert">
          <span>
            Changes could not be synchronized. They may not be available on
            another device.
          </span>
          <Button type="button" variant="secondary" onClick={sync.retry}>
            Retry sync
          </Button>
        </div>
      ) : (
        state &&
        state !== "error" && (
          <output
            className={styles.syncStatus}
            data-state={state}
            aria-live="polite"
          >
            <span className={styles.syncIndicator} aria-hidden="true" />
            {SYNC_MESSAGES[state]}
          </output>
        )
      )}
    </div>
  );
}

export default function App({ account }: AppProps) {
  const [isAddOpen, setIsAddOpen] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const addTriggerRef = useRef<HTMLButtonElement>(null);
  const restoreAddFocus = useRef(false);

  const persistenceStatus = usePersistenceStatus((state) => state.status);
  const items = useListStore((state) => state.items);

  function openAdd(trigger: HTMLButtonElement) {
    addTriggerRef.current = trigger;
    setIsAddOpen(true);
  }

  useLayoutEffect(() => {
    if (isAddOpen || !restoreAddFocus.current) return;

    restoreAddFocus.current = false;
    const target = addTriggerRef.current?.isConnected
      ? addTriggerRef.current
      : addButtonRef.current;
    target?.focus();
  }, [isAddOpen]);

  function getPersistenceWarning() {
    if (persistenceStatus === "read-error") {
      return "Could not load saved tasks. Saving is disabled to protect existing data. Copy any new tasks before refreshing or closing this page.";
    }

    if (persistenceStatus === "write-error") {
      return "Your changes could not be saved. Copy your tasks before refreshing or closing this page.";
    }

    if (persistenceStatus === "sync-error") {
      return "Could not synchronize tabs. Saving is disabled. Copy any unsaved tasks before refreshing or closing this page.";
    }

    return (
      <>
        <p>
          The saved list changed. Changes in this tab are not saved. Copy the
          complete list below to a safe place before reloading. You will need to
          reapply your changes manually.
        </p>
        <label htmlFor="conflict-tasks">
          Copy this tab's complete task list before reloading:
        </label>
        <textarea
          className={styles.conflictTasks}
          id="conflict-tasks"
          value={JSON.stringify(items, null, 2)}
          readOnly
          rows={8}
        />
        <Button type="button" onClick={() => window.location.reload()}>
          Discard local changes and reload
        </Button>
      </>
    );
  }

  return (
    <main className={styles.app}>
      <AddItemModal
        isOpen={isAddOpen}
        onClose={() => {
          restoreAddFocus.current = true;
          setIsAddOpen(false);
        }}
        triggerRef={addTriggerRef}
      />
      <section className={styles.container} aria-labelledby="main-title">
        <AppHeader addButtonRef={addButtonRef} onAdd={openAdd} />
        {account}
        {persistenceStatus !== "ok" && (
          <div role="alert" className={styles.storageWarning}>
            {getPersistenceWarning()}
          </div>
        )}
        <div className={styles.stickyControls}>
          <SearchFilter />
          <Toolbar />
        </div>
        <ItemList onAddItem={openAdd} />
        <div id="status" className="sr-only" aria-live="polite" />
      </section>
    </main>
  );
}
