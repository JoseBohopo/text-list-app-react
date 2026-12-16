import {
  guestCopyPendingKey,
  parseGuestCopyRequest,
  sameGuestCopyRequest,
} from "./guestCopyRequest";
import type { CopyGuestTasksRequest } from "./guestCopyRequest";
import {
  guestCopyReceiptKey,
  guestCopySignature,
  parseGuestCopyReceipt,
} from "./guestCopyReceipt";
import { LIST_STORE, openListDatabase } from "./indexedDbStorage";
import type { ListKey } from "./indexedDbStorage";
import { openListSync } from "./listSync";
import { copyGuestTasks } from "./guestTaskCopyStorage";

type BeginResult =
  | {
      status: "created" | "existing" | "other-operation" | "cancelled";
      request: CopyGuestTasksRequest;
    }
  | {
      status: "already-copied";
      request: CopyGuestTasksRequest;
      revision: number;
    };

function parsePending(value: unknown, accountKey: ListKey) {
  const request = parseGuestCopyRequest(value);

  if (request.accountKey !== accountKey) {
    throw new Error("Pending copy belongs to another account");
  }

  return request;
}

export async function beginGuestCopy(
  input: CopyGuestTasksRequest
): Promise<BeginResult> {
  const request = parseGuestCopyRequest(input);
  const key = guestCopyPendingKey(request.accountKey);
  const database = await openListDatabase();

  try {
    return await new Promise<BeginResult>((resolve, reject) => {
      const transaction = database.transaction(LIST_STORE, "readwrite");
      const store = transaction.objectStore(LIST_STORE);
      const receiptRead: IDBRequest<unknown> = store.get(
        guestCopyReceiptKey(request.operationId)
      );
      const read: IDBRequest<unknown> = store.get(key);

      let result: BeginResult | undefined;
      let failure: Error | undefined;

      read.onsuccess = () => {
        try {
          if (receiptRead.result !== undefined) {
            const receipt = parseGuestCopyReceipt(receiptRead.result, request);

            result =
              receipt.status === "cancelled"
                ? { status: "cancelled", request }
                : {
                    status: "already-copied",
                    request,
                    revision: receipt.revision,
                  };
            return;
          }
          if (read.result === undefined) {
            store.put(request, key);
            result = { status: "created", request };
            return;
          }

          const pending = parsePending(read.result, request.accountKey);

          if (pending.operationId === request.operationId) {
            if (!sameGuestCopyRequest(pending, request)) {
              throw new Error("Copy operation ID already used");
            }

            result = { status: "existing", request: pending };
            return;
          }

          result = { status: "other-operation", request: pending };
        } catch (error) {
          failure =
            error instanceof Error
              ? error
              : new Error("Could not save pending copy", { cause: error });
          transaction.abort();
        }
      };

      transaction.oncomplete = () => {
        if (!result) {
          reject(
            new Error("Pending copy transaction completed without a result")
          );
          return;
        }
        resolve(result);
      };

      transaction.onabort = () => {
        reject(
          failure ?? transaction.error ?? new Error("Pending copy aborted")
        );
      };
    });
  } finally {
    database.close();
  }
}

export async function readPendingGuestCopy(
  accountKey: ListKey
): Promise<CopyGuestTasksRequest | null> {
  const key = guestCopyPendingKey(accountKey);
  const database = await openListDatabase();

  try {
    const value = await new Promise<unknown>((resolve, reject) => {
      const transaction = database.transaction(LIST_STORE, "readonly");
      const read: IDBRequest<unknown> = transaction
        .objectStore(LIST_STORE)
        .get(key);
      let result: unknown;

      read.onsuccess = () => {
        result = read.result;
      };

      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Pending copy read aborted"));
    });

    return value === undefined ? null : parsePending(value, accountKey);
  } finally {
    database.close();
  }
}

export async function finishGuestCopy(
  input: CopyGuestTasksRequest,
  options: { preserveCopied?: boolean } = {}
): Promise<ReturnType<typeof parseGuestCopyReceipt>> {
  const request = parseGuestCopyRequest(input);
  const pendingKey = guestCopyPendingKey(request.accountKey);
  const receiptKey = guestCopyReceiptKey(request.operationId);
  const database = await openListDatabase();

  try {
    return await new Promise<ReturnType<typeof parseGuestCopyReceipt>>(
      (resolve, reject) => {
        const transaction = database.transaction(LIST_STORE, "readwrite");
        const store = transaction.objectStore(LIST_STORE);
        const receiptRead: IDBRequest<unknown> = store.get(receiptKey);
        const pendingRead: IDBRequest<unknown> = store.get(pendingKey);

        let result: ReturnType<typeof parseGuestCopyReceipt> | undefined;
        let failure: Error | undefined;

        pendingRead.onsuccess = () => {
          try {
            const pending =
              pendingRead.result === undefined
                ? null
                : parsePending(pendingRead.result, request.accountKey);

            if (
              pending?.operationId === request.operationId &&
              !sameGuestCopyRequest(pending, request)
            ) {
              throw new Error("Copy operation ID already used");
            }

            if (receiptRead.result === undefined) {
              store.put(
                { signature: guestCopySignature(request), cancelled: true },
                receiptKey
              );
              result = { status: "cancelled" };
            } else {
              result = parseGuestCopyReceipt(receiptRead.result, request);
            }

            if (
              pending &&
              sameGuestCopyRequest(pending, request) &&
              !(options.preserveCopied && result.status === "copied")
            ) {
              store.delete(pendingKey);
            }
          } catch (error) {
            failure =
              error instanceof Error
                ? error
                : new Error("Could not finish pending copy", { cause: error });
            transaction.abort();
          }
        };

        transaction.oncomplete = () => {
          if (!result) {
            reject(
              new Error("Copy finish transaction completed without a result")
            );
            return;
          }
          resolve(result);
        };

        transaction.onabort = () => {
          reject(
            failure ?? transaction.error ?? new Error("Copy finish aborted")
          );
        };
      }
    );
  } finally {
    database.close();
  }
}

export async function executePendingGuestCopy(request: CopyGuestTasksRequest) {
  const result = await copyGuestTasks(request);

  if (result.status === "copied" || result.status === "already-copied") {
    const sync = openListSync(
      () => {},
      (error) => console.error("Task synchronization failed.", error),
      request.accountKey
    );

    try {
      sync.notify();
    } finally {
      sync.close();
    }
  }

  return result;
}
