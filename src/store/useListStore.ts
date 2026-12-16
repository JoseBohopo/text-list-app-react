import { create } from "zustand";
import { devtools, persist } from "zustand/middleware";
import type { PersistStorage } from "zustand/middleware";
import { createIndexedDbPersistence } from "./indexedDbPersistence";
import { openListSync } from "./listSync";
import type { ListKey, SaveResult } from "./indexedDbStorage";
import type { PersistedList } from "./validatePersistedState";
import { usePersistenceStatus } from "./usePersistenceStatus";
import { isValidPersistedState } from "./validatePersistedState";
import type { Item, ListStore } from "./types/useListStore.types";
import { HISTORY_LIMIT, pushHistory } from "./listHistory";

let nextId = 1;

const STORAGE_NAME = "listStore";

let readFailed = false;
let conflictDetected = false;
let syncFailed = false;
let pendingWrites = 0;
let refreshPending = false;
let refreshInProgress = false;

let indexedDb = createIndexedDbPersistence();
let hydrationStarted = false;
let initialSyncReserved = false;
let syncChannel: ReturnType<typeof openListSync> | undefined;

function warnBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = "";
}

function failSync(error: unknown) {
  syncFailed = true;
  console.error("Could not synchronize tabs.", error);

  if (!readFailed && !conflictDetected) {
    usePersistenceStatus.getState().setStatus("sync-error");
  }
}

function requestRefresh() {
  refreshPending = true;
  flushRefresh();
}

function flushRefresh() {
  if (
    !refreshPending ||
    initialSyncReserved ||
    refreshInProgress ||
    pendingWrites > 0 ||
    readFailed ||
    conflictDetected ||
    syncFailed ||
    usePersistenceStatus.getState().status !== "ok" ||
    !useListStore.persist.hasHydrated()
  ) {
    return;
  }

  refreshPending = false;
  refreshInProgress = true;
  void refreshFromStorage();
}

async function refreshFromStorage() {
  try {
    await useListStore.persist.rehydrate();
  } catch (error) {
    readFailed = true;
    usePersistenceStatus.getState().setStatus("read-error");
    console.error("Could not synchronize tasks.", error);
  } finally {
    refreshInProgress = false;
    flushRefresh();
  }
}

function notifyWrite() {
  if (!syncChannel || syncFailed) return;

  try {
    syncChannel.notify();
  } catch (error) {
    failSync(error);
  }
}

async function runWrite(operation: () => Promise<SaveResult>) {
  if (readFailed || conflictDetected || syncFailed) return;

  pendingWrites += 1;

  if (pendingWrites === 1 && typeof window !== "undefined") {
    window.addEventListener("beforeunload", warnBeforeUnload);
  }
  usePersistenceStatus.getState().setPendingWrites(pendingWrites);

  try {
    const result = await operation();

    if (result.status === "conflict") {
      conflictDetected = true;
      usePersistenceStatus.getState().setStatus("conflict");
      return;
    }

    if (!readFailed && !conflictDetected && !syncFailed) {
      usePersistenceStatus.getState().setStatus("ok");
    }

    notifyWrite();
  } catch (error) {
    if (!readFailed && !conflictDetected && !syncFailed) {
      usePersistenceStatus.getState().setStatus("write-error");
    }
    console.error("Could not save task data.", error);
  } finally {
    pendingWrites -= 1;

    if (pendingWrites === 0 && typeof window !== "undefined") {
      window.removeEventListener("beforeunload", warnBeforeUnload);
    }
    usePersistenceStatus.getState().setPendingWrites(pendingWrites);
    flushRefresh();
  }
}

const storage: PersistStorage<PersistedList["state"]> = {
  getItem: (name) => {
    hydrationStarted = true;
    return indexedDb.storage.getItem(name);
  },
  setItem: (name, value) =>
    runWrite(() => indexedDb.storage.setItem(name, value)),
  removeItem: (name) => runWrite(() => indexedDb.storage.removeItem(name)),
};

const calcFocusIndex = (newItems: ListStore["items"], currentIndex: number) => {
  if (newItems.length === 0) return -1;
  if (currentIndex >= newItems.length) return newItems.length - 1;
  return currentIndex;
};

function toggleCompletion(item: Item): Item {
  return {
    ...item,
    completed: !item.completed,
    completedAt: item.completed ? undefined : new Date().toISOString(),
  };
}

function allocateNextId(items: Item[]): number {
  const highestId = items.reduce((max, item) => Math.max(max, item.id), 0);
  nextId = Math.max(nextId, highestId + 1);
  return nextId++;
}

function isSameItem(a: Item, b: Item): boolean {
  return (
    a.id === b.id &&
    a.taskIdentity === b.taskIdentity &&
    a.text === b.text &&
    a.selected === b.selected &&
    a.priority === b.priority &&
    a.category === b.category &&
    a.dueDate === b.dueDate &&
    a.completed === b.completed &&
    a.createdAt === b.createdAt &&
    a.completedAt === b.completedAt &&
    a.timeEstimate === b.timeEstimate
  );
}

export const useListStore = create<ListStore>()(
  devtools(
    persist(
      (set, get) => ({
        items: [],
        focusedIndex: 0,
        history: [],
        filters: {
          search: "",
          showCompleted: true,
        },

        reset: () => {
          nextId = 1;
          set(
            {
              items: [],
              focusedIndex: 0,
              history: [],
              filters: { search: "", showCompleted: true },
            },
            false,
            "reset"
          );
        },
        addItem: (
          text,
          priority = "medium",
          category = "personal",
          dueDate?: string
        ) =>
          set(
            (s) => {
              const highestId = s.items.reduce(
                (max, item) => Math.max(max, item.id),
                0
              );
              nextId = Math.max(nextId, highestId + 1);

              return {
                history: pushHistory(s),
                items: [
                  ...s.items,
                  {
                    id: nextId++,
                    taskIdentity: crypto.randomUUID(),
                    text,
                    selected: false,
                    priority,
                    category,
                    dueDate,
                    completed: false,
                    createdAt: new Date().toISOString(),
                  },
                ],
              };
            },
            false,
            "addItem"
          ),

        combineItems: (existingId, draft, combined, expectedExisting) => {
          let applied = false;

          set(
            (s) => {
              const existing = s.items.find((item) => item.id === existingId);
              if (
                !existing ||
                existing.completed ||
                !isSameItem(existing, expectedExisting)
              ) {
                return s;
              }
              if (!existing || existing.completed) return s;

              const createdAt = new Date().toISOString();
              const draftItem: Item = {
                ...draft,
                id: allocateNextId(s.items),
                taskIdentity: crypto.randomUUID(),
                selected: false,
                completed: false,
                createdAt,
              };

              const combinedItem: Item = {
                ...existing,
                ...combined,
                taskIdentity: crypto.randomUUID(),
                dueDate: combined.dueDate,
                id: allocateNextId(s.items),
                selected: false,
                completed: false,
                completedAt: undefined,
                createdAt,
              };

              applied = true;

              return {
                history: pushHistory({
                  ...s,
                  items: [...s.items, draftItem],
                }),
                items: s.items.map((item) =>
                  item.id === existingId ? combinedItem : item
                ),
              };
            },
            false,
            "combineItems"
          );

          return applied;
        },

        toggleItem: (id) =>
          set(
            (s) => ({
              history: pushHistory(s),
              items: s.items.map((item) =>
                item.id === id ? { ...item, selected: !item.selected } : item
              ),
            }),
            false,
            "toggleItem"
          ),
        setItemsSelected: (ids, selected) => {
          const idSet = new Set(ids);

          set(
            (s) => {
              const hasChanges = s.items.some(
                (item) => idSet.has(item.id) && item.selected !== selected
              );

              if (!hasChanges) return s;

              return {
                history: pushHistory(s),
                items: s.items.map((item) =>
                  idSet.has(item.id) ? { ...item, selected } : item
                ),
              };
            },
            false,
            "setItemsSelected"
          );
        },
        completedItem: (id) =>
          set(
            (s) => ({
              history: pushHistory(s),
              items: s.items.map((item) =>
                item.id === id ? toggleCompletion(item) : item
              ),
            }),
            false,
            "completedItem"
          ),
        completeAfterSelectionClick: (id, firstSnapshot) => {
          let applied = false;

          set(
            (s) => {
              const previous = firstSnapshot.items.find(
                (item) => item.id === id
              );
              const current = s.items.find((item) => item.id === id);

              if (
                s.history.at(-1) !== firstSnapshot ||
                !previous ||
                !current ||
                current.selected === previous.selected
              ) {
                return s;
              }

              applied = true;

              return {
                items: s.items.map((item) =>
                  item.id === id
                    ? { ...toggleCompletion(item), selected: previous.selected }
                    : item
                ),
              };
            },
            false,
            "completeAfterSelectionClick"
          );

          return applied;
        },

        updateItem: (id, updates) =>
          set(
            (s) => ({
              history: pushHistory(s),
              items: s.items.map((item) =>
                item.id === id ? { ...item, ...updates } : item
              ),
            }),
            false,
            "updateItem"
          ),
        updateItemIfUnchanged: (expected, updates) => {
          const current = get().items.find((item) => item.id === expected.id);

          if (!current || !isSameItem(current, expected)) {
            return false;
          }

          get().updateItem(expected.id, updates);
          return true;
        },

        setFilters: (newFilters) =>
          set(
            (s) => ({
              filters: { ...s.filters, ...newFilters },
            }),
            false,
            "setFilters"
          ),

        removeSelected: () =>
          set(
            (s) => {
              const newItems = s.items.filter((item) => !item.selected);
              return {
                history: pushHistory(s),
                items: newItems,
                focusedIndex: calcFocusIndex(newItems, s.focusedIndex),
              };
            },
            false,
            "removeSelected"
          ),

        removeItem: (id) =>
          set(
            (s) => {
              const removedIndex = s.items.findIndex((item) => item.id === id);
              if (removedIndex === -1) return s;

              const newItems = s.items.filter((item) => item.id !== id);
              const focusedIndex =
                s.focusedIndex > removedIndex
                  ? s.focusedIndex - 1
                  : calcFocusIndex(newItems, s.focusedIndex);

              return {
                history: pushHistory(s),
                items: newItems,
                focusedIndex,
              };
            },
            false,
            "removeItem"
          ),

        setFocusIndex: (index) =>
          set(
            (s) => {
              if (index < 0 || index >= s.items.length) return s;
              return { focusedIndex: index };
            },
            false,
            "setFocusIndex"
          ),

        undo: () => {
          const { history } = get();
          if (!history.length) return false;
          const prev = history.at(-1)!;
          set({ ...prev, history: history.slice(0, -1) }, false, "undo");
          return true;
        },

        getSelectedItem: () => get().items.find((item) => item.selected),
      }),
      {
        name: STORAGE_NAME,
        storage,
        skipHydration: true,
        onRehydrateStorage: () => (_state, error: unknown) => {
          if (error !== undefined) {
            indexedDb.discardRead();
            readFailed = true;
            usePersistenceStatus.getState().setStatus("read-error");
            console.error("Could not load task data.", error);
          }

          queueMicrotask(flushRefresh);
        },
        partialize: (state) => ({
          items: state.items,
          focusedIndex: state.focusedIndex,
          history: state.history,
          filters: state.filters,
        }),
        merge: (persistedState, currentState) => {
          if (!indexedDb.adoptRead()) {
            refreshPending = true;
            return currentState;
          }

          if (persistedState === undefined) {
            return {
              ...currentState,
              items: [],
              focusedIndex: 0,
              history: [],
              filters: { search: "", showCompleted: true },
            };
          }

          const persisted: unknown = { state: persistedState };

          if (!isValidPersistedState(persisted)) {
            throw new Error("Invalid saved task data");
          }

          return {
            ...currentState,
            ...persisted.state,
            history: persisted.state.history.slice(-HISTORY_LIMIT),
          };
        },
      }
    ),
    { name: "ListStore" }
  )
);

export function configureInitialWorkspace(key: ListKey): void {
  if (
    initialSyncReserved ||
    hydrationStarted ||
    pendingWrites > 0 ||
    indexedDb.hasUnsettledWork() ||
    usePersistenceStatus.getState().status !== "ok"
  ) {
    throw new Error("Cannot change task workspace after initialization");
  }

  const nextPersistence = createIndexedDbPersistence(key);
  const nextChannel =
    typeof window === "undefined"
      ? undefined
      : openListSync(requestRefresh, failSync, key);

  syncChannel?.close();
  syncChannel = nextChannel;
  indexedDb = nextPersistence;
  refreshPending = false;
}

let initialWorkspace: { key: ListKey; promise: Promise<void> } | undefined;

export function isActiveWorkspace(key: ListKey): boolean {
  return initialWorkspace?.key === key && useListStore.persist.hasHydrated();
}

async function refreshAfterInitialSync(): Promise<void> {
  do {
    refreshPending = false;
    await useListStore.persist.rehydrate();

    if (
      !useListStore.persist.hasHydrated() ||
      pendingWrites > 0 ||
      refreshInProgress ||
      indexedDb.hasUnsettledWork() ||
      usePersistenceStatus.getState().status !== "ok"
    ) {
      throw new Error(
        "Could not safely refresh the workspace after initial sync"
      );
    }
  } while (refreshPending);
}

export async function withInitialSyncReservation<T>(
  key: ListKey,
  operation: () => Promise<T>
): Promise<T> {
  const activeWorkspace = initialWorkspace;

  if (
    initialSyncReserved ||
    (activeWorkspace
      ? activeWorkspace.key !== key || hasUnsettledWorkspace()
      : hydrationStarted ||
        pendingWrites > 0 ||
        indexedDb.hasUnsettledWork() ||
        usePersistenceStatus.getState().status !== "ok")
  ) {
    throw new Error("Cannot initialize sync while workspace is active");
  }

  initialSyncReserved = true;

  try {
    if (!activeWorkspace) return await operation();

    let result: T;

    try {
      result = await operation();
    } catch (error) {
      try {
        await refreshAfterInitialSync();
      } catch (refreshError) {
        throw new AggregateError(
          [error, refreshError],
          "Initial sync and workspace refresh failed"
        );
      }
      throw error;
    }

    await refreshAfterInitialSync();
    return result;
  } finally {
    initialSyncReserved = false;
    flushRefresh();
  }
}

function waitForInitialHydration(): Promise<void> {
  return new Promise((resolve, reject) => {
    function check() {
      if (usePersistenceStatus.getState().status === "read-error") {
        cleanup();
        reject(new Error("Could not load the task workspace"));
      } else if (useListStore.persist.hasHydrated()) {
        cleanup();
        resolve();
      }
    }

    function cleanup() {
      stopHydration();
      stopStatus();
    }

    const stopHydration = useListStore.persist.onFinishHydration(check);
    const stopStatus = usePersistenceStatus.subscribe(check);

    check();
  });
}

export function initializeWorkspace(key: ListKey): Promise<void> {
  if (initialSyncReserved) {
    return Promise.reject(
      new Error("Cannot initialize workspace while initial sync is running")
    );
  }
  if (initialWorkspace) {
    if (initialWorkspace.key !== key) {
      return Promise.reject(
        new Error("A different task workspace has already been selected")
      );
    }

    return initialWorkspace.promise;
  }

  const promise = Promise.resolve()
    .then(() => {
      configureInitialWorkspace(key);
      return useListStore.persist.rehydrate();
    })
    .then(() => waitForInitialHydration());

  initialWorkspace = { key, promise };
  return promise;
}

export function hasUnsettledWorkspace(): boolean {
  return (
    !useListStore.persist.hasHydrated() ||
    pendingWrites > 0 ||
    refreshPending ||
    refreshInProgress ||
    indexedDb.hasUnsettledWork() ||
    usePersistenceStatus.getState().status !== "ok"
  );
}

if (typeof window !== "undefined") {
  try {
    syncChannel = openListSync(requestRefresh, failSync);
  } catch (error) {
    failSync(error);
  }

  window.addEventListener("focus", requestRefresh);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      requestRefresh();
    }
  });
}
