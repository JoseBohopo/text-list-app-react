import {
  LIST_KEY,
  LIST_STORE,
  openListDatabase,
  parseListValue,
  storedListOrNull,
  type ListKey,
} from "./indexedDbStorage";
import { prepareGuestTaskCopy } from "./prepareGuestTaskCopy";
import {
  guestCopyPendingKey,
  isAccountKey,
  parseGuestCopyRequest,
  sameGuestCopyRequest,
  type CopyGuestTasksRequest,
} from "./guestCopyRequest";
import {
  guestCopyReceiptKey,
  guestCopySignature,
  parseGuestCopyReceipt,
} from "./guestCopyReceipt";
import type { PersistedList } from "./validatePersistedState";

type CopyGuestTasksResult =
  | { status: "copied" | "already-copied"; revision: number }
  | { status: "conflict"; source: "guest" | "account" | "history" }
  | { status: "cancelled" };

function prepareGuestCopyHistory(
  guest: PersistedList,
  request: CopyGuestTasksRequest,
  storedHistory: unknown
):
  | { status: "conflict" }
  | { status: "ready"; history: string[]; changed: boolean } {
  const history = new Set(parseGuestCopyHistory(storedHistory));
  const selectedIds = new Set(request.selectedIds);
  const allowedRecopies = new Set(request.recopyIds ?? []);

  const selectedTasks = guest.state.items.filter((item) =>
    selectedIds.has(item.id)
  );

  const hasUnapprovedRecopy = selectedTasks.some(
    (item) =>
      item.taskIdentity !== undefined &&
      history.has(item.taskIdentity) &&
      !allowedRecopies.has(item.id)
  );

  if (hasUnapprovedRecopy) return { status: "conflict" };

  const previousSize = history.size;

  selectedTasks.forEach((item) => {
    if (item.taskIdentity !== undefined) {
      history.add(item.taskIdentity);
    }
  });

  return {
    status: "ready",
    history: Array.from(history),
    changed: history.size !== previousSize,
  };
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

type GuestCopyPlan =
  | CopyGuestTasksResult
  | {
      status: "ready";
      revision: number;
      copied: PersistedList;
      updatedHistory: string[] | null;
    };

function planGuestCopy(
  request: CopyGuestTasksRequest,
  records: {
    receipt: unknown;
    pending: unknown;
    guest: unknown;
    account: unknown;
    history: unknown;
  }
): GuestCopyPlan {
  if (records.receipt !== undefined) {
    const receipt = parseGuestCopyReceipt(records.receipt, request);

    if (receipt.status === "cancelled") {
      return { status: "cancelled" };
    }

    return { status: "already-copied", revision: receipt.revision };
  }

  if (records.pending === undefined) {
    throw new Error("No pending copy operation");
  }

  const pending = parseGuestCopyRequest(records.pending);

  if (!sameGuestCopyRequest(pending, request)) {
    throw new Error("Pending copy request does not match");
  }

  const guest = storedListOrNull(records.guest);
  const account = storedListOrNull(records.account);

  if (guest?.revision !== request.guestRevision) {
    return { status: "conflict", source: "guest" };
  }

  if ((account?.revision ?? null) !== request.accountRevision) {
    return { status: "conflict", source: "account" };
  }

  const guestValue = parseListValue(guest.value);
  if (guestValue === null) {
    throw new Error("No guest tasks available");
  }

  const accountValue = account ? parseListValue(account.value) : null;
  const copied = prepareGuestTaskCopy(
    guestValue,
    accountValue,
    request.selectedIds
  );

  const copyHistory = prepareGuestCopyHistory(
    guestValue,
    request,
    records.history
  );

  if (copyHistory.status === "conflict") {
    return { status: "conflict", source: "history" };
  }

  const revision = (request.accountRevision ?? 0) + 1;
  if (!Number.isSafeInteger(revision)) {
    throw new TypeError("List revision limit reached");
  }

  return {
    status: "ready",
    revision,
    copied,
    updatedHistory: copyHistory.changed ? copyHistory.history : null,
  };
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
  const { operationId, accountKey } = checkedRequest;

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
          const plan = planGuestCopy(checkedRequest, {
            receipt: receiptRequest.result,
            pending: pendingRequest.result,
            guest: guestRequest.result,
            account: accountRequest.result,
            history: historyRequest.result,
          });

          if (plan.status !== "ready") {
            result = plan;
            return;
          }

          store.put(
            { revision: plan.revision, value: JSON.stringify(plan.copied) },
            accountKey
          );

          if (plan.updatedHistory !== null) {
            store.put(plan.updatedHistory, historyKey);
          }

          store.put({ signature, revision: plan.revision }, receiptKey);
          result = { status: "copied", revision: plan.revision };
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
