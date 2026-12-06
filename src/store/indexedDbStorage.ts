import { isValidPersistedState } from "./validatePersistedState";
import type { PersistedList } from "./validatePersistedState";
import { prepareGuestTaskCopy } from "./prepareGuestTaskCopy";
import {
  guestCopyPendingKey,
  parseGuestCopyRequest,
  sameGuestCopyRequest,
  type CopyGuestTasksRequest,
  isAccountKey,
} from "./guestCopyRequest";
import {
  guestCopyReceiptKey,
  guestCopySignature,
  parseGuestCopyReceipt,
} from "./guestCopyReceipt";

const DATABASE_NAME = "text-list-app";
const DATABASE_VERSION = 1;
export const LIST_STORE = "lists";

export function openListDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    let blocked = false;

    request.onupgradeneeded = () => {
      if (blocked) {
        request.transaction?.abort();
        return;
      }

      request.result.createObjectStore(LIST_STORE);
    };

    request.onblocked = () => {
      blocked = true;
      reject(new Error("Could not open the task database: upgrade blocked"));
    };

    request.onerror = () => {
      reject(request.error ?? new Error("Could not open the task database"));
    };

    request.onsuccess = () => {
      if (blocked) {
        request.result.close();
        return;
      }

      resolve(request.result);
    };
  });
}

export const LIST_KEY = "listStore";

export type ListKey = typeof LIST_KEY | `account:${string}`;

export function accountListKey(userId: string): ListKey {
  const id = userId.trim();
  if (!id) throw new Error("Missing account ID");

  return `account:${id}`;
}

interface StoredList {
  revision: number;
  value: string | null;
}

export type SaveResult =
  { status: "saved"; revision: number } | { status: "conflict" };

function isStoredList(value: unknown): value is StoredList {
  if (
    typeof value !== "object" ||
    value === null ||
    !("revision" in value) ||
    !("value" in value)
  ) {
    return false;
  }

  return (
    typeof value.revision === "number" &&
    Number.isSafeInteger(value.revision) &&
    value.revision > 0 &&
    (value.value === null || typeof value.value === "string")
  );
}

export async function saveList(
  expectedRevision: number | null,
  value: string | null,
  key: ListKey = LIST_KEY
): Promise<SaveResult> {
  if (
    expectedRevision !== null &&
    (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)
  ) {
    throw new Error("Invalid expected revision");
  }

  const database = await openListDatabase();

  try {
    return await new Promise<SaveResult>((resolve, reject) => {
      const transaction = database.transaction(LIST_STORE, "readwrite");
      const store = transaction.objectStore(LIST_STORE);
      const request: IDBRequest<unknown> = store.get(key);

      let result: SaveResult | undefined;
      let validationError: Error | undefined;

      request.onsuccess = () => {
        const current = request.result;
        let stored: StoredList | null = null;

        if (current !== undefined) {
          if (!isStoredList(current)) {
            validationError = new Error("Invalid stored list");
            transaction.abort();
            return;
          }

          stored = current;
        }

        const currentRevision = stored?.revision ?? null;

        if (currentRevision !== expectedRevision) {
          result = { status: "conflict" };
          return;
        }

        const nextRevision = (currentRevision ?? 0) + 1;

        if (!Number.isSafeInteger(nextRevision)) {
          validationError = new Error("List revision limit reached");
          transaction.abort();
          return;
        }

        store.put({ revision: nextRevision, value }, key);
        result = { status: "saved", revision: nextRevision };
      };

      transaction.oncomplete = () => {
        if (result === undefined) {
          reject(new Error("List transaction completed without a result"));
          return;
        }

        resolve(result);
      };

      transaction.onabort = () => {
        reject(
          validationError ??
            transaction.error ??
            new Error("List transaction aborted")
        );
      };
    });
  } finally {
    database.close();
  }
}

function parseListValue(value: string | null): PersistedList | null {
  if (value === null) return null;

  const parsed: unknown = JSON.parse(value);

  if (!isValidPersistedState(parsed)) {
    throw new Error("Invalid saved task data");
  }

  return parsed;
}

type CopyGuestTasksResult =
  | { status: "copied" | "already-copied"; revision: number }
  | { status: "conflict"; source: "guest" | "account" | "history" }
  | { status: "cancelled" };

function storedListOrNull(value: unknown): StoredList | null {
  if (value === undefined) return null;
  if (!isStoredList(value)) throw new Error("Invalid stored list");
  return value;
}

function parseGuestCopyHistory(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("Invalid copy history");

  const identities: unknown[] = value;

  if (
    !identities.every(
      (identity): identity is string =>
        typeof identity === "string" && identity.length > 0
    )
  ) {
    throw new Error("Invalid copy history");
  }

  return identities;
}

function guestCopyHistoryKey(accountKey: ListKey): string {
  if (!isAccountKey(accountKey)) {
    throw new Error("Invalid account for copy history");
  }

  return `copy-history:${accountKey}`;
}

export async function readGuestCopyHistory(
  accountKey: ListKey
): Promise<string[]> {
  const key = guestCopyHistoryKey(accountKey);
  const database = await openListDatabase();

  try {
    const value = await new Promise<unknown>((resolve, reject) => {
      const transaction = database.transaction(LIST_STORE, "readonly");
      const request = transaction.objectStore(LIST_STORE).get(key);

      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("History read aborted"));
    });

    return parseGuestCopyHistory(value);
  } finally {
    database.close();
  }
}

export async function copyGuestTasks(
  request: CopyGuestTasksRequest
): Promise<CopyGuestTasksResult> {
  const checkedRequest = parseGuestCopyRequest(request);
  const {
    operationId,
    accountKey,
    guestRevision,
    accountRevision,
    selectedIds,
  } = checkedRequest;

  const signature = guestCopySignature(checkedRequest);
  const receiptKey = guestCopyReceiptKey(operationId);
  const historyKey = guestCopyHistoryKey(accountKey);
  const database = await openListDatabase();

  try {
    return await new Promise<CopyGuestTasksResult>((resolve, reject) => {
      const transaction = database.transaction(LIST_STORE, "readwrite");
      const store = transaction.objectStore(LIST_STORE);

      const receiptRequest: IDBRequest<unknown> = store.get(receiptKey);
      const guestRequest: IDBRequest<unknown> = store.get(LIST_KEY);
      const pendingRequest: IDBRequest<unknown> = store.get(
        guestCopyPendingKey(accountKey)
      );
      const historyRequest: IDBRequest<unknown> = store.get(historyKey);
      const accountRequest: IDBRequest<unknown> = store.get(accountKey);

      let result: CopyGuestTasksResult | undefined;
      let failure: Error | undefined;

      accountRequest.onsuccess = () => {
        try {
          const receipt = receiptRequest.result;

          if (receipt !== undefined) {
            const savedReceipt = parseGuestCopyReceipt(receipt, checkedRequest);

            if (savedReceipt.status === "cancelled") {
              result = { status: "cancelled" };
              return;
            }

            result = {
              status: "already-copied",
              revision: savedReceipt.revision,
            };
            return;
          }

          if (pendingRequest.result === undefined) {
            throw new Error("No pending copy operation");
          }

          const pending = parseGuestCopyRequest(pendingRequest.result);

          if (!sameGuestCopyRequest(pending, checkedRequest)) {
            throw new Error("Pending copy request does not match");
          }

          const guest = storedListOrNull(guestRequest.result);
          const account = storedListOrNull(accountRequest.result);

          if (guest?.revision !== guestRevision) {
            result = { status: "conflict", source: "guest" };
            return;
          }

          if ((account?.revision ?? null) !== accountRevision) {
            result = { status: "conflict", source: "account" };
            return;
          }

          const guestValue = parseListValue(guest.value);
          if (guestValue === null) {
            throw new Error("No guest tasks available");
          }

          const accountValue = account ? parseListValue(account.value) : null;
          const copied = prepareGuestTaskCopy(
            guestValue,
            accountValue,
            selectedIds
          );

          const history = new Set(parseGuestCopyHistory(historyRequest.result));
          const selected = new Set(selectedIds);
          const allowedRecopies = new Set(checkedRequest.recopyIds ?? []);

          for (const item of guestValue.state.items) {
            if (
              selected.has(item.id) &&
              item.taskIdentity !== undefined &&
              history.has(item.taskIdentity) &&
              !allowedRecopies.has(item.id)
            ) {
              result = { status: "conflict", source: "history" };
              return;
            }
          }
          let historyChanged = false;

          for (const item of guestValue.state.items) {
            if (
              selected.has(item.id) &&
              item.taskIdentity !== undefined &&
              !history.has(item.taskIdentity)
            ) {
              history.add(item.taskIdentity);
              historyChanged = true;
            }
          }

          const revision = (accountRevision ?? 0) + 1;
          if (!Number.isSafeInteger(revision)) {
            throw new TypeError("List revision limit reached");
          }

          store.put({ revision, value: JSON.stringify(copied) }, accountKey);
          if (historyChanged) {
            store.put(Array.from(history), historyKey);
          }
          store.put({ signature, revision }, receiptKey);
          result = { status: "copied", revision };
        } catch (error) {
          failure =
            error instanceof Error
              ? error
              : new Error("Copy transaction failed", { cause: error });
          transaction.abort();
        }
      };

      transaction.oncomplete = () => {
        if (result === undefined) {
          reject(new Error("Copy transaction completed without a result"));
          return;
        }
        resolve(result);
      };

      transaction.onabort = () => {
        reject(failure ?? transaction.error ?? new Error("Copy aborted"));
      };
    });
  } finally {
    database.close();
  }
}

export async function readList(key: ListKey = LIST_KEY): Promise<{
  revision: number;
  value: PersistedList | null;
} | null> {
  const database = await openListDatabase();

  try {
    const stored = await new Promise<StoredList | null>((resolve, reject) => {
      const transaction = database.transaction(LIST_STORE, "readonly");
      const store = transaction.objectStore(LIST_STORE);
      const request: IDBRequest<unknown> = store.get(key);

      let result: StoredList | null | undefined;
      let validationError: Error | undefined;

      request.onsuccess = () => {
        const current = request.result;

        if (current === undefined) {
          result = null;
          return;
        }

        if (!isStoredList(current)) {
          validationError = new Error("Invalid stored list");
          transaction.abort();
          return;
        }

        result = current;
      };

      transaction.oncomplete = () => {
        if (result === undefined) {
          reject(new Error("List read completed without a result"));
          return;
        }

        resolve(result);
      };

      transaction.onabort = () => {
        reject(
          validationError ?? transaction.error ?? new Error("List read aborted")
        );
      };
    });
    if (stored === null) return null;

    return {
      revision: stored.revision,
      value: parseListValue(stored.value),
    };
  } finally {
    database.close();
  }
}

export function createListWriter(
  initialRevision: number | null,
  key: ListKey = LIST_KEY
) {
  let revision = initialRevision;
  let conflictDetected = false;
  let queue: Promise<void> = Promise.resolve();

  return (value: string | null): Promise<SaveResult> => {
    const operation = queue.then(async () => {
      if (conflictDetected) {
        return { status: "conflict" } as const;
      }

      const result = await saveList(revision, value, key);

      if (result.status === "saved") {
        revision = result.revision;
      } else {
        conflictDetected = true;
      }

      return result;
    });

    queue = operation.then(
      () => undefined,
      () => undefined
    );

    return operation;
  };
}
