import {
  LIST_STORE,
  openListDatabase,
  parseListValue,
  storedListOrNull,
  type ListKey,
  type SaveResult,
} from "./indexedDbStorage";
import { isAccountKey } from "./guestCopyRequest";
import type { RemoteTaskRow, TaskPayload } from "./remoteTasks";
import {
  fingerprintOfPayload,
  matchesSavedTask,
  type SyncSnapshot,
} from "./syncPlan";
import { isDateString, isPositiveInteger, isRecord } from "./validation";
import {
  isValidPersistedState,
  type PersistedList,
} from "./validatePersistedState";

type PendingOperation =
  | { kind: "create"; operationId: string; task: TaskPayload }
  | {
      kind: "update";
      operationId: string;
      task: TaskPayload;
      expectedRevision: number;
      restore?: true;
    }
  | {
      kind: "delete";
      operationId: string;
      id: string;
      expectedRevision: number;
    };

export interface SyncCheckpoint {
  snapshot: SyncSnapshot;
  pending: PendingOperation | null;
}

interface StoredCheckpoint {
  revision: number;
  value: SyncCheckpoint;
}

function isNonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isTaskPayload(value: unknown): value is TaskPayload {
  if (!isRecord(value)) return false;

  return (
    isNonemptyString(value.id) &&
    typeof value.text === "string" &&
    typeof value.priority === "string" &&
    typeof value.category === "string" &&
    (value.due_date === null || typeof value.due_date === "string") &&
    typeof value.completed === "boolean" &&
    (value.completed_at === null || typeof value.completed_at === "string") &&
    (value.time_estimate === null ||
      value.time_estimate === "5min" ||
      value.time_estimate === "30min" ||
      value.time_estimate === "1h" ||
      value.time_estimate === "2h+") &&
    typeof value.created_at === "string"
  );
}

function isPendingOperation(value: unknown): value is PendingOperation | null {
  if (value === null) return true;
  if (!isRecord(value) || !isNonemptyString(value.operationId)) return false;

  switch (value.kind) {
    case "create":
      return isTaskPayload(value.task);
    case "update":
      return (
        isTaskPayload(value.task) &&
        isPositiveInteger(value.expectedRevision) &&
        (value.restore === undefined || value.restore === true)
      );
    case "delete":
      return (
        isNonemptyString(value.id) && isPositiveInteger(value.expectedRevision)
      );
    default:
      return false;
  }
}

function isSyncCheckpoint(value: unknown): value is SyncCheckpoint {
  if (!isRecord(value) || !isRecord(value.snapshot)) return false;

  const validSnapshot = Object.entries(value.snapshot).every(
    ([id, entry]) =>
      isNonemptyString(id) &&
      isRecord(entry) &&
      isPositiveInteger(entry.revision) &&
      typeof entry.fingerprint === "string" &&
      (entry.deleted === undefined || entry.deleted === true)
  );

  return validSnapshot && isPendingOperation(value.pending);
}

function isStoredCheckpoint(value: unknown): value is StoredCheckpoint {
  return (
    isRecord(value) &&
    isPositiveInteger(value.revision) &&
    isSyncCheckpoint(value.value)
  );
}

export function checkpointKey(accountKey: ListKey): string {
  if (!isAccountKey(accountKey)) {
    throw new Error("Invalid account");
  }

  return `sync-checkpoint:${accountKey}`;
}

export async function readSyncCheckpoint(
  accountKey: ListKey
): Promise<StoredCheckpoint | null> {
  const key = checkpointKey(accountKey);
  const database = await openListDatabase();

  try {
    return await new Promise<StoredCheckpoint | null>((resolve, reject) => {
      const transaction = database.transaction(LIST_STORE, "readonly");
      const request: IDBRequest<unknown> = transaction
        .objectStore(LIST_STORE)
        .get(key);

      let result: StoredCheckpoint | null | undefined;
      let failure: Error | undefined;

      request.onsuccess = () => {
        if (request.result === undefined) {
          result = null;
        } else if (isStoredCheckpoint(request.result)) {
          result = request.result;
        } else {
          failure = new Error("Invalid sync checkpoint");
          transaction.abort();
        }
      };

      transaction.oncomplete = () => {
        if (result === undefined) {
          reject(new Error("Sync checkpoint read completed without a result"));
        } else {
          resolve(result);
        }
      };

      transaction.onabort = () => {
        reject(
          failure ??
            transaction.error ??
            new Error("Sync checkpoint read aborted")
        );
      };
    });
  } finally {
    database.close();
  }
}

export async function saveSyncCheckpoint(
  accountKey: ListKey,
  expectedRevision: number | null,
  value: SyncCheckpoint
): Promise<SaveResult> {
  const key = checkpointKey(accountKey);

  if (expectedRevision !== null && !isPositiveInteger(expectedRevision)) {
    throw new Error("Invalid expected revision");
  }
  if (!isSyncCheckpoint(value)) {
    throw new Error("Invalid sync checkpoint");
  }

  const checkpoint = structuredClone(value);
  const database = await openListDatabase();

  try {
    return await new Promise<SaveResult>((resolve, reject) => {
      const transaction = database.transaction(LIST_STORE, "readwrite");
      const store = transaction.objectStore(LIST_STORE);
      const request: IDBRequest<unknown> = store.get(key);

      let result: SaveResult | undefined;
      let failure: Error | undefined;

      request.onsuccess = () => {
        let currentRevision: number | null = null;

        if (request.result !== undefined) {
          if (!isStoredCheckpoint(request.result)) {
            failure = new Error("Invalid sync checkpoint");
            transaction.abort();
            return;
          }
          currentRevision = request.result.revision;
        }

        if (currentRevision !== expectedRevision) {
          result = { status: "conflict" };
          return;
        }

        const revision = (currentRevision ?? 0) + 1;
        if (!Number.isSafeInteger(revision)) {
          failure = new Error("Sync checkpoint revision limit reached");
          transaction.abort();
          return;
        }

        try {
          store.put({ revision, value: checkpoint }, key);
          result = { status: "saved", revision };
        } catch (error) {
          failure =
            error instanceof Error
              ? error
              : new Error("Could not save sync checkpoint", { cause: error });
          transaction.abort();
        }
      };

      transaction.oncomplete = () => {
        if (result === undefined) {
          reject(new Error("Sync checkpoint write completed without a result"));
        } else {
          resolve(result);
        }
      };

      transaction.onabort = () => {
        reject(
          failure ??
            transaction.error ??
            new Error("Sync checkpoint write aborted")
        );
      };
    });
  } finally {
    database.close();
  }
}

function initialSyncRevision(
  storedList: unknown,
  storedCheckpoint: unknown,
  expectedRevision: number | null
): number | null {
  if (storedCheckpoint !== undefined) {
    if (!isStoredCheckpoint(storedCheckpoint)) {
      throw new Error("Invalid sync checkpoint");
    }

    return null;
  }

  const list = storedListOrNull(storedList);

  if (list !== null) {
    parseListValue(list.value);
  }

  if ((list?.revision ?? null) !== expectedRevision) {
    return null;
  }

  const revision = (list?.revision ?? 0) + 1;

  if (!Number.isSafeInteger(revision)) {
    throw new TypeError("List revision limit reached");
  }

  return revision;
}

function observeTransactionAbort(
  transaction: IDBTransaction,
  signal?: AbortSignal
) {
  let cancelled = false;

  function cancel() {
    try {
      transaction.abort();
      cancelled = true;
    } catch (error) {
      if (!(
        error instanceof DOMException && error.name === "InvalidStateError"
      )) {
        throw error;
      }
    }
  }

  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();

  return {
    wasCancelled: () => cancelled,
    cleanup: () => signal?.removeEventListener("abort", cancel),
  };
}

export async function saveInitialSyncState(
  accountKey: ListKey,
  expectedRevision: number | null,
  list: PersistedList,
  snapshot: SyncSnapshot,
  signal?: AbortSignal
): Promise<SaveResult> {
  const key = checkpointKey(accountKey);

  if (expectedRevision !== null && !isPositiveInteger(expectedRevision)) {
    throw new Error("Invalid expected revision");
  }
  if (!isValidPersistedState(list)) {
    throw new Error("Invalid saved task data");
  }

  const checkpoint: SyncCheckpoint = { snapshot, pending: null };
  if (!isSyncCheckpoint(checkpoint)) {
    throw new Error("Invalid sync checkpoint");
  }

  signal?.throwIfAborted();

  const listValue = JSON.stringify(list);
  const checkpointValue = structuredClone(checkpoint);
  const database = await openListDatabase();

  try {
    signal?.throwIfAborted();

    return await new Promise<SaveResult>((resolve, reject) => {
      const transaction = database.transaction(LIST_STORE, "readwrite");
      const store = transaction.objectStore(LIST_STORE);
      const listRequest: IDBRequest<unknown> = store.get(accountKey);
      const checkpointRequest: IDBRequest<unknown> = store.get(key);

      let result: SaveResult | undefined;
      let failure: Error | undefined;
      const abort = observeTransactionAbort(transaction, signal);

      checkpointRequest.onsuccess = () => {
        try {
          const revision = initialSyncRevision(
            listRequest.result,
            checkpointRequest.result,
            expectedRevision
          );

          if (revision === null) {
            result = { status: "conflict" };
            return;
          }

          store.put({ revision, value: listValue }, accountKey);
          store.put({ revision: 1, value: checkpointValue }, key);
          result = { status: "saved", revision };
        } catch (error) {
          if (abort.wasCancelled()) return;

          failure =
            error instanceof Error
              ? error
              : new Error("Initial sync save failed", { cause: error });
          transaction.abort();
        }
      };

      transaction.oncomplete = () => {
        abort.cleanup();

        if (result === undefined) {
          reject(new Error("Initial sync completed without a result"));
          return;
        }

        resolve(result);
      };

      transaction.onabort = () => {
        abort.cleanup();

        const reason: unknown = signal?.reason;
        const cancellationError =
          reason instanceof Error
            ? reason
            : new Error("Initial sync cancelled", { cause: reason });

        const transactionError = transaction.error
          ? new Error("Initial sync transaction failed", {
              cause: transaction.error,
            })
          : new Error("Initial sync aborted");

        reject(
          failure ??
            (abort.wasCancelled() ? cancellationError : transactionError)
        );
      };
    });
  } finally {
    database.close();
  }
}

function confirmPendingDeletion(
  checkpoint: SyncCheckpoint,
  pending: Extract<PendingOperation, { kind: "delete" }>,
  saved: RemoteTaskRow
): SyncCheckpoint {
  const previous = Object.hasOwn(checkpoint.snapshot, pending.id)
    ? checkpoint.snapshot[pending.id]
    : undefined;

  if (
    !isPositiveInteger(pending.expectedRevision) ||
    !previous ||
    previous.deleted ||
    previous.revision !== pending.expectedRevision
  ) {
    throw new Error("Unexpected checkpoint snapshot");
  }

  if (
    saved.id !== pending.id ||
    !isPositiveInteger(saved.revision) ||
    saved.revision !== pending.expectedRevision + 1 ||
    !isDateString(saved.deleted_at) ||
    fingerprintOfPayload(saved) !== previous.fingerprint
  ) {
    throw new Error("Invalid deletion response");
  }

  return {
    snapshot: {
      ...checkpoint.snapshot,
      [pending.id]: {
        ...previous,
        revision: saved.revision,
        deleted: true,
      },
    },
    pending: null,
  };
}

export function confirmPendingTask(
  checkpoint: SyncCheckpoint,
  operationId: string,
  saved: RemoteTaskRow
): SyncCheckpoint {
  const pending = checkpoint.pending;

  if (pending?.operationId !== operationId) {
    throw new Error("Pending operation changed");
  }

  if (pending.kind === "delete") {
    return confirmPendingDeletion(checkpoint, pending, saved);
  }

  const id = pending.task.id;
  const previous = Object.hasOwn(checkpoint.snapshot, id)
    ? checkpoint.snapshot[id]
    : undefined;

  if (pending.kind === "create" && previous !== undefined) {
    throw new Error("Unexpected checkpoint snapshot");
  }

  if (
    pending.kind === "update" &&
    (!isPositiveInteger(pending.expectedRevision) ||
      previous?.revision !== pending.expectedRevision ||
      pending.restore !== previous?.deleted)
  ) {
    throw new Error("Unexpected checkpoint snapshot");
  }

  const expectedRevision =
    pending.kind === "create" ? 1 : pending.expectedRevision + 1;

  if (
    !isPositiveInteger(saved.revision) ||
    saved.revision !== expectedRevision
  ) {
    throw new Error("Invalid remote revision");
  }
  if (!matchesSavedTask(pending.task, saved)) {
    throw new Error("Saved task differs from pending task");
  }

  return {
    snapshot: {
      ...checkpoint.snapshot,
      [id]: {
        revision: saved.revision,
        fingerprint: fingerprintOfPayload(pending.task),
      },
    },
    pending: null,
  };
}

export async function saveReconciledSyncState(
  accountKey: ListKey,
  expectedListRevision: number,
  expectedCheckpointRevision: number,
  list: PersistedList,
  snapshot: SyncCheckpoint["snapshot"],
  signal?: AbortSignal
): Promise<SaveResult | { status: "unchanged" }> {
  const key = checkpointKey(accountKey);
  const nextCheckpoint: SyncCheckpoint = { snapshot, pending: null };

  if (
    !isPositiveInteger(expectedListRevision) ||
    !isPositiveInteger(expectedCheckpointRevision)
  ) {
    throw new Error("Invalid expected revision");
  }
  if (!isValidPersistedState(list)) {
    throw new Error("Invalid saved task data");
  }
  if (!isSyncCheckpoint(nextCheckpoint)) {
    throw new Error("Invalid sync checkpoint");
  }

  const listValue = JSON.stringify(list);
  const checkpointValue = structuredClone(nextCheckpoint);
  signal?.throwIfAborted();
  const database = await openListDatabase();

  try {
    signal?.throwIfAborted();
    return await new Promise<SaveResult | { status: "unchanged" }>(
      (resolve, reject) => {
        const transaction = database.transaction(LIST_STORE, "readwrite");
        const store = transaction.objectStore(LIST_STORE);
        const listRequest: IDBRequest<unknown> = store.get(accountKey);
        const checkpointRequest: IDBRequest<unknown> = store.get(key);

        let result: SaveResult | { status: "unchanged" } | undefined;
        let failure: Error | undefined;

        const abort = observeTransactionAbort(transaction, signal);

        checkpointRequest.onsuccess = () => {
          try {
            const listRecord = storedListOrNull(listRequest.result);
            const checkpoint = checkpointRequest.result;

            if (listRecord) parseListValue(listRecord.value);

            if (checkpoint !== undefined && !isStoredCheckpoint(checkpoint)) {
              throw new Error("Invalid sync checkpoint");
            }

            if (
              !listRecord ||
              !checkpoint ||
              listRecord.revision !== expectedListRevision ||
              checkpoint.revision !== expectedCheckpointRevision ||
              checkpoint.value.pending !== null
            ) {
              result = { status: "conflict" };
              return;
            }

            if (
              listRecord.value === listValue &&
              JSON.stringify(checkpoint.value.snapshot) ===
                JSON.stringify(checkpointValue.snapshot)
            ) {
              result = { status: "unchanged" };
              return;
            }

            const listRevision = listRecord.revision + 1;
            const checkpointRevision = checkpoint.revision + 1;

            if (
              !Number.isSafeInteger(listRevision) ||
              !Number.isSafeInteger(checkpointRevision)
            ) {
              throw new TypeError("Sync revision limit reached");
            }

            store.put({ revision: listRevision, value: listValue }, accountKey);
            store.put(
              { revision: checkpointRevision, value: checkpointValue },
              key
            );
            result = { status: "saved", revision: listRevision };
          } catch (error) {
            if (abort.wasCancelled()) return;
            failure =
              error instanceof Error
                ? error
                : new Error("Reconciled sync save failed", { cause: error });
            transaction.abort();
          }
        };

        transaction.oncomplete = () => {
          abort.cleanup();
          if (result === undefined) {
            reject(new Error("Reconciled sync completed without a result"));
          } else {
            resolve(result);
          }
        };

        transaction.onabort = () => {
          abort.cleanup();
          const reason: unknown = signal?.reason;
          const cancellationError =
            reason instanceof Error
              ? reason
              : new Error("Reconciled sync cancelled", { cause: reason });

          reject(
            failure ??
              (abort.wasCancelled()
                ? cancellationError
                : (transaction.error ?? new Error("Reconciled sync aborted")))
          );
        };
      }
    );
  } finally {
    database.close();
  }
}
