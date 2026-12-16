import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  accountListKey,
  readList,
  saveList,
  LIST_STORE,
  openListDatabase,
} from "../indexedDbStorage";
import type { Item } from "../types/useListStore.types";
import type { PersistedList } from "../validatePersistedState";
import {
  beginGuestCopy,
  finishGuestCopy,
  readPendingGuestCopy,
  executePendingGuestCopy,
} from "../guestCopyPending";
import { copyGuestTasks, readGuestCopyHistory } from "../guestTaskCopyStorage";

async function readCopyHistory(accountKey: string): Promise<unknown> {
  const database = await openListDatabase();

  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(LIST_STORE, "readonly");
      const request = transaction
        .objectStore(LIST_STORE)
        .get(`copy-history:${accountKey}`);

      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("History read aborted"));
    });
  } finally {
    database.close();
  }
}

function task(id: number, text: string): Item {
  return {
    id,
    text,
    selected: false,
    priority: "medium",
    category: "personal",
    completed: false,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function list(items: Item[]): PersistedList {
  return {
    state: {
      items,
      focusedIndex: 0,
      history: [],
      filters: { search: "", showCompleted: true },
    },
    version: 0,
  };
}

function mockBroadcastChannel() {
  const names: string[] = [];
  const postMessage = vi.fn();
  const close = vi.fn();

  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage = null;
      onmessageerror = null;
      postMessage = postMessage;
      close = close;

      constructor(name: string) {
        names.push(name);
      }
    }
  );

  return { names, postMessage, close };
}

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("copies once per operation", async () => {
  const guest = list([task(1, "First"), task(2, "Second")]);
  const account = list([task(1, "Existing")]);
  const accountKey = accountListKey("alice");

  await saveList(null, JSON.stringify(guest));
  await saveList(null, JSON.stringify(account), accountKey);

  const request = {
    operationId: "operation-1",
    accountKey,
    guestRevision: 1,
    accountRevision: 1,
    selectedIds: [2],
  };

  await expect(copyGuestTasks(request)).rejects.toThrow(
    "No pending copy operation"
  );

  await beginGuestCopy(request);

  await expect(copyGuestTasks(request)).resolves.toEqual({
    status: "copied",
    revision: 2,
  });

  await expect(copyGuestTasks(request)).resolves.toEqual({
    status: "already-copied",
    revision: 2,
  });

  await expect(
    copyGuestTasks({ ...request, selectedIds: [1] })
  ).rejects.toThrow("Copy operation ID already used");

  expect(await readList()).toEqual({ revision: 1, value: guest });

  const copied = await readList(accountKey);
  expect(copied?.value?.state.items).toEqual([
    task(1, "Existing"),
    task(2, "Second"),
  ]);
});

it("rejects a stale guest revision without changing the account", async () => {
  const guest = list([task(1, "Guest")]);
  const account = list([task(1, "Existing")]);
  const accountKey = accountListKey("alice");

  await saveList(null, JSON.stringify(guest));
  await saveList(null, JSON.stringify(account), accountKey);
  await saveList(1, JSON.stringify(guest));

  const request = {
    operationId: "operation-1",
    accountKey,
    guestRevision: 1,
    accountRevision: 1,
    selectedIds: [1],
  };

  await beginGuestCopy(request);

  await expect(copyGuestTasks(request)).resolves.toEqual({
    status: "conflict",
    source: "guest",
  });

  expect(await readList(accountKey)).toEqual({ revision: 1, value: account });

  await expect(
    copyGuestTasks({ ...request, guestRevision: 2 })
  ).rejects.toThrow("Pending copy request does not match");
});

it("detects a concurrent account write without losing either result", async () => {
  const guest = list([task(1, "Guest")]);
  const account = list([task(1, "Existing")]);
  const updated = list([task(1, "Existing"), task(2, "Other tab")]);
  const accountKey = accountListKey("alice");

  await saveList(null, JSON.stringify(guest));
  await saveList(null, JSON.stringify(account), accountKey);

  const request = {
    operationId: "operation-1",
    accountKey,
    guestRevision: 1,
    accountRevision: 1,
    selectedIds: [1],
  };

  await beginGuestCopy(request);

  const [copyResult, writeResult] = await Promise.all([
    copyGuestTasks(request),
    saveList(1, JSON.stringify(updated), accountKey),
  ]);

  if (copyResult.status === "copied") {
    expect(writeResult).toEqual({ status: "conflict" });
    expect(await readList(accountKey)).toMatchObject({
      revision: 2,
      value: {
        state: { items: [task(1, "Existing"), task(2, "Guest")] },
      },
    });
  } else {
    expect(copyResult).toEqual({ status: "conflict", source: "account" });
    expect(writeResult).toEqual({ status: "saved", revision: 2 });
    expect(await readList(accountKey)).toEqual({ revision: 2, value: updated });
  }

  expect(await readList()).toEqual({ revision: 1, value: guest });
});

it("rolls back the account write if saving the receipt fails", async () => {
  const guest = list([{ ...task(1, "Guest"), taskIdentity: "guest-id" }]);
  const account = list([task(1, "Existing")]);
  const accountKey = accountListKey("alice");

  await saveList(null, JSON.stringify(guest));
  await saveList(null, JSON.stringify(account), accountKey);

  const request = {
    operationId: "operation-1",
    accountKey,
    guestRevision: 1,
    accountRevision: 1,
    selectedIds: [1],
  };

  await beginGuestCopy(request);

  const descriptor = Object.getOwnPropertyDescriptor(
    IDBObjectStore.prototype,
    "put"
  );

  if (!descriptor || typeof descriptor.value !== "function") {
    throw new Error("IndexedDB put method unavailable");
  }

  const originalPut = descriptor.value as IDBObjectStore["put"];
  const putSpy = vi
    .spyOn(IDBObjectStore.prototype, "put")
    .mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey
    ) {
      if (typeof key === "string" && key.startsWith("copy-receipt:")) {
        throw new Error("Receipt write failed");
      }
      return originalPut.call(this, value, key);
    });

  try {
    await expect(copyGuestTasks(request)).rejects.toThrow(
      "Receipt write failed"
    );
  } finally {
    putSpy.mockRestore();
  }

  expect(await readList(accountKey)).toEqual({ revision: 1, value: account });
  expect(await readCopyHistory(accountKey)).toBeUndefined();
  expect(await readList()).toEqual({ revision: 1, value: guest });

  await expect(copyGuestTasks(request)).resolves.toEqual({
    status: "copied",
    revision: 2,
  });
  expect(await readCopyHistory(accountKey)).toEqual(["guest-id"]);
});

it("deduplicates concurrent retries even after a later account update", async () => {
  const guest = list([task(1, "Guest")]);
  const accountKey = accountListKey("alice");

  await saveList(null, JSON.stringify(guest));

  const request = {
    operationId: "operation-1",
    accountKey,
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  await beginGuestCopy(request);

  const results = await Promise.all([
    copyGuestTasks(request),
    copyGuestTasks(request),
  ]);

  expect(results).toContainEqual({ status: "copied", revision: 1 });
  expect(results).toContainEqual({ status: "already-copied", revision: 1 });

  const saved = await readList(accountKey);
  if (!saved?.value) throw new Error("Account list was not saved");

  const updated = {
    ...saved.value,
    state: {
      ...saved.value.state,
      items: [...saved.value.state.items, task(2, "Another tab")],
    },
  };

  await expect(
    saveList(1, JSON.stringify(updated), accountKey)
  ).resolves.toEqual({
    status: "saved",
    revision: 2,
  });

  await expect(copyGuestTasks(request)).resolves.toEqual({
    status: "already-copied",
    revision: 1,
  });

  expect(await readList(accountKey)).toEqual({ revision: 2, value: updated });
});

it("does not restart a cancelled operation or remove another pending copy", async () => {
  const accountKey = accountListKey("alice");
  const request = {
    operationId: "operation-1",
    accountKey,
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  await expect(finishGuestCopy(request)).resolves.toEqual({
    status: "cancelled",
  });

  await expect(beginGuestCopy(request)).resolves.toEqual({
    status: "cancelled",
    request,
  });

  await expect(copyGuestTasks(request)).resolves.toEqual({
    status: "cancelled",
  });

  const next = { ...request, operationId: "operation-2" };
  await beginGuestCopy(next);

  await finishGuestCopy(request);
  expect(await readPendingGuestCopy(accountKey)).toEqual(next);
});

it("finishes a successful copy and permits a new intentional copy", async () => {
  const guest = list([task(1, "Guest")]);
  const accountKey = accountListKey("alice");

  await saveList(null, JSON.stringify(guest));

  const request = {
    operationId: "operation-1",
    accountKey,
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  await beginGuestCopy(request);
  await expect(copyGuestTasks(request)).resolves.toEqual({
    status: "copied",
    revision: 1,
  });

  await expect(
    finishGuestCopy(request, { preserveCopied: true })
  ).resolves.toEqual({
    status: "copied",
    revision: 1,
  });

  expect(await readPendingGuestCopy(accountKey)).toEqual(request);

  await expect(finishGuestCopy(request)).resolves.toEqual({
    status: "copied",
    revision: 1,
  });
  expect(await readPendingGuestCopy(accountKey)).toBeNull();

  await expect(beginGuestCopy(request)).resolves.toEqual({
    status: "already-copied",
    request,
    revision: 1,
  });

  const next = {
    ...request,
    operationId: "operation-2",
    accountRevision: 1,
  };

  await expect(beginGuestCopy(next)).resolves.toEqual({
    status: "created",
    request: next,
  });
  await expect(copyGuestTasks(next)).resolves.toEqual({
    status: "copied",
    revision: 2,
  });

  const saved = await readList(accountKey);
  expect(saved?.value?.state.items).toEqual([
    task(1, "Guest"),
    task(2, "Guest"),
  ]);
  expect(await readList()).toEqual({ revision: 1, value: guest });
});

it("settles a concurrent copy and cancellation without partial changes", async () => {
  const guest = list([task(1, "Guest")]);
  const accountKey = accountListKey("alice");

  await saveList(null, JSON.stringify(guest));

  const request = {
    operationId: "operation-1",
    accountKey,
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  await beginGuestCopy(request);

  const [attempt, finished] = await Promise.all([
    copyGuestTasks(request),
    finishGuestCopy(request, { preserveCopied: true }),
  ]);

  if (finished.status === "copied") {
    expect(attempt).toEqual({ status: "copied", revision: 1 });
    expect(await readList(accountKey)).toMatchObject({
      revision: 1,
      value: { state: { items: [task(1, "Guest")] } },
    });
  } else {
    expect(attempt).toEqual({ status: "cancelled" });
    expect(await readList(accountKey)).toBeNull();
  }
  expect(await readPendingGuestCopy(accountKey)).toEqual(
    finished.status === "copied" ? request : null
  );
  expect(await readList()).toEqual({ revision: 1, value: guest });
});

it("retries notification after a committed copy without duplicating tasks", async () => {
  const channel = mockBroadcastChannel();
  channel.postMessage.mockImplementationOnce(() => {
    throw new Error("Notification failed");
  });

  const accountKey = accountListKey("alice");
  await saveList(null, JSON.stringify(list([task(1, "Guest")])));

  const request = {
    operationId: "operation-notification",
    accountKey,
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  await beginGuestCopy(request);

  await expect(executePendingGuestCopy(request)).rejects.toThrow(
    "Notification failed"
  );

  expect(await readPendingGuestCopy(accountKey)).toEqual(request);
  expect(await readList(accountKey)).toMatchObject({
    revision: 1,
    value: { state: { items: [task(1, "Guest")] } },
  });

  await expect(executePendingGuestCopy(request)).resolves.toEqual({
    status: "already-copied",
    revision: 1,
  });

  expect(channel.names).toEqual([
    `text-list-app:${accountKey}`,
    `text-list-app:${accountKey}`,
  ]);
  expect(channel.postMessage).toHaveBeenCalledTimes(2);
  expect(channel.postMessage).toHaveBeenLastCalledWith("list-updated");
  expect(channel.close).toHaveBeenCalledTimes(2);
  expect(await readPendingGuestCopy(accountKey)).toEqual(request);
  expect(await readList(accountKey)).toMatchObject({
    revision: 1,
    value: { state: { items: [task(1, "Guest")] } },
  });
});

it("does not notify for a conflict or cancellation", async () => {
  const channel = mockBroadcastChannel();
  const accountKey = accountListKey("alice");
  const guest = JSON.stringify(list([task(1, "Guest")]));

  await saveList(null, guest);
  await saveList(1, guest);

  const request = {
    operationId: "operation-conflict",
    accountKey,
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  await beginGuestCopy(request);

  await expect(executePendingGuestCopy(request)).resolves.toEqual({
    status: "conflict",
    source: "guest",
  });

  await finishGuestCopy(request);

  await expect(executePendingGuestCopy(request)).resolves.toEqual({
    status: "cancelled",
  });

  expect(channel.names).toEqual([]);
  expect(channel.postMessage).not.toHaveBeenCalled();
  expect(await readList(accountKey)).toBeNull();
});

it("records copied guest identities separately for each account", async () => {
  const guest = list([
    { ...task(1, "First"), taskIdentity: "guest-first" },
    { ...task(2, "Second"), taskIdentity: "guest-second" },
  ]);
  const alice = accountListKey("alice");
  const bob = accountListKey("bob");

  await saveList(null, JSON.stringify(guest));

  const aliceRequest = {
    operationId: "alice-copy",
    accountKey: alice,
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  await beginGuestCopy(aliceRequest);
  await copyGuestTasks(aliceRequest);
  await copyGuestTasks(aliceRequest);

  expect(await readCopyHistory(alice)).toEqual(["guest-first"]);
  expect(await readCopyHistory(bob)).toBeUndefined();

  const bobRequest = {
    operationId: "bob-copy",
    accountKey: bob,
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [2],
  };

  await beginGuestCopy(bobRequest);
  await copyGuestTasks(bobRequest);

  expect(await readCopyHistory(alice)).toEqual(["guest-first"]);
  expect(await readCopyHistory(bob)).toEqual(["guest-second"]);
  expect(await readGuestCopyHistory(alice)).toEqual(["guest-first"]);
  expect(await readGuestCopyHistory(bob)).toEqual(["guest-second"]);
  expect(await readGuestCopyHistory(accountListKey("charlie"))).toEqual([]);
});

it("requires explicit permission to copy a task again", async () => {
  const guest = list([{ ...task(1, "Guest"), taskIdentity: "guest-id" }]);
  const accountKey = accountListKey("alice");

  await saveList(null, JSON.stringify(guest));

  const first = {
    operationId: "first-copy",
    accountKey,
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  await beginGuestCopy(first);
  await expect(copyGuestTasks(first)).resolves.toEqual({
    status: "copied",
    revision: 1,
  });

  await finishGuestCopy(first);

  const duplicate = {
    ...first,
    operationId: "unapproved-copy",
    accountRevision: 1,
  };

  await beginGuestCopy(duplicate);
  await expect(copyGuestTasks(duplicate)).resolves.toEqual({
    status: "conflict",
    source: "history",
  });

  expect((await readList(accountKey))?.revision).toBe(1);
  expect(await readGuestCopyHistory(accountKey)).toEqual(["guest-id"]);
  await finishGuestCopy(duplicate);

  const approved = {
    ...duplicate,
    operationId: "approved-copy",
    recopyIds: [1],
  };

  await beginGuestCopy(approved);
  await expect(copyGuestTasks({ ...approved, recopyIds: [] })).rejects.toThrow(
    "Pending copy request does not match"
  );
  await expect(copyGuestTasks(approved)).resolves.toEqual({
    status: "copied",
    revision: 2,
  });

  await expect(copyGuestTasks(approved)).resolves.toEqual({
    status: "already-copied",
    revision: 2,
  });

  await expect(copyGuestTasks({ ...approved, recopyIds: [] })).rejects.toThrow(
    "Copy operation ID already used"
  );
  expect(await readGuestCopyHistory(accountKey)).toEqual(["guest-id"]);
});

it("rejects a copy when only some previously copied tasks are authorized", async () => {
  const accountKey = accountListKey("alice");
  const guest = list([
    { ...task(1, "First"), taskIdentity: "first-id" },
    { ...task(2, "Second"), taskIdentity: "second-id" },
  ]);

  await saveList(null, JSON.stringify(guest));

  const first = {
    operationId: "first-copy",
    accountKey,
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1, 2],
  };

  await beginGuestCopy(first);
  await expect(copyGuestTasks(first)).resolves.toEqual({
    status: "copied",
    revision: 1,
  });
  await finishGuestCopy(first);

  const partial = {
    ...first,
    operationId: "partial-recopy",
    accountRevision: 1,
    recopyIds: [1],
  };

  await beginGuestCopy(partial);
  await expect(copyGuestTasks(partial)).resolves.toEqual({
    status: "conflict",
    source: "history",
  });

  const unchanged = await readList(accountKey);
  expect(unchanged?.revision).toBe(1);
  expect(unchanged?.value?.state.items).toHaveLength(2);
  await finishGuestCopy(partial);

  const approved = {
    ...partial,
    operationId: "approved-recopy",
    recopyIds: [1, 2],
  };

  await beginGuestCopy(approved);
  await expect(copyGuestTasks(approved)).resolves.toEqual({
    status: "copied",
    revision: 2,
  });

  expect((await readList(accountKey))?.value?.state.items).toHaveLength(4);
});

it("treats a reused numeric ID as a different guest task", async () => {
  const accountKey = accountListKey("alice");
  const original = list([
    { ...task(1, "Original"), taskIdentity: "original-id" },
  ]);

  await saveList(null, JSON.stringify(original));

  const first = {
    operationId: "first-copy",
    accountKey,
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  await beginGuestCopy(first);
  await expect(copyGuestTasks(first)).resolves.toEqual({
    status: "copied",
    revision: 1,
  });
  await finishGuestCopy(first);

  const replacement = list([
    { ...task(1, "Replacement"), taskIdentity: "replacement-id" },
  ]);
  await expect(saveList(1, JSON.stringify(replacement))).resolves.toEqual({
    status: "saved",
    revision: 2,
  });

  const second = {
    ...first,
    operationId: "replacement-copy",
    guestRevision: 2,
    accountRevision: 1,
  };

  await beginGuestCopy(second);
  await expect(copyGuestTasks(second)).resolves.toEqual({
    status: "copied",
    revision: 2,
  });

  expect(await readGuestCopyHistory(accountKey)).toEqual([
    "original-id",
    "replacement-id",
  ]);
  expect(
    (await readList(accountKey))?.value?.state.items.map((item) => item.text)
  ).toEqual(["Original", "Replacement"]);
});
