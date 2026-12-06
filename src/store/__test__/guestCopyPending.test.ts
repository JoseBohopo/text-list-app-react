import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { beginGuestCopy, readPendingGuestCopy } from "../guestCopyPending";
import {
  accountListKey,
  LIST_KEY,
  LIST_STORE,
  openListDatabase,
} from "../indexedDbStorage";

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("persists one pending request and recognizes its retry", async () => {
  const accountKey = accountListKey("alice");
  const request = {
    operationId: "operation-1",
    accountKey,
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1, 2],
  };

  expect(await readPendingGuestCopy(accountKey)).toBeNull();

  await expect(beginGuestCopy(request)).resolves.toEqual({
    status: "created",
    request,
  });

  expect(await readPendingGuestCopy(accountKey)).toEqual(request);

  await expect(beginGuestCopy(request)).resolves.toEqual({
    status: "existing",
    request,
  });

  await expect(
    beginGuestCopy({ ...request, selectedIds: [1] })
  ).rejects.toThrow("Copy operation ID already used");

  expect(await readPendingGuestCopy(accountKey)).toEqual(request);
});

it("does not overwrite a concurrent operation or mix accounts", async () => {
  const alice = accountListKey("alice");
  const bob = accountListKey("bob");

  const first = {
    operationId: "operation-1",
    accountKey: alice,
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  const second = { ...first, operationId: "operation-2" };

  const results = await Promise.all([
    beginGuestCopy(first),
    beginGuestCopy(second),
  ]);

  expect(results.map((result) => result.status).sort()).toEqual([
    "created",
    "other-operation",
  ]);

  const saved = await readPendingGuestCopy(alice);
  expect(saved).toEqual(
    results.find((result) => result.status === "created")?.request
  );
  expect(
    results.find((result) => result.status === "other-operation")?.request
  ).toEqual(saved);

  expect(await readPendingGuestCopy(bob)).toBeNull();
  await expect(readPendingGuestCopy(LIST_KEY)).rejects.toThrow(
    "Invalid account for pending copy"
  );
});

it("rejects a pending request stored under another account", async () => {
  const alice = accountListKey("alice");
  const database = await openListDatabase();

  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(LIST_STORE, "readwrite");
      transaction.objectStore(LIST_STORE).put(
        {
          operationId: "operation-1",
          accountKey: accountListKey("bob"),
          guestRevision: 1,
          accountRevision: null,
          selectedIds: [1],
        },
        `copy-pending:${alice}`
      );

      transaction.oncomplete = () => resolve();
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Test transaction aborted"));
    });
  } finally {
    database.close();
  }

  await expect(readPendingGuestCopy(alice)).rejects.toThrow(
    "Pending copy belongs to another account"
  );
});
