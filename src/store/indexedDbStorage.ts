import { isValidPersistedState } from "./validatePersistedState";
import type { PersistedList } from "./validatePersistedState";
import { isPositiveInteger } from "./validation";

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
    isPositiveInteger(value.revision) &&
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
        const stored = request.result;

        if (stored !== undefined && !isStoredList(stored)) {
          validationError = new Error("Invalid stored list");
          transaction.abort();
          return;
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

export function parseListValue(value: string | null): PersistedList | null {
  if (value === null) return null;

  const parsed: unknown = JSON.parse(value);

  if (!isValidPersistedState(parsed)) {
    throw new Error("Invalid saved task data");
  }

  return parsed;
}

export function storedListOrNull(value: unknown): StoredList | null {
  if (value === undefined) return null;
  if (!isStoredList(value)) throw new Error("Invalid stored list");
  return value;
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
        const stored = request.result;

        if (stored !== undefined && !isStoredList(stored)) {
          validationError = new Error("Invalid stored list");
          transaction.abort();
          return;
        }

        result = stored ?? null;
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
