import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  accountListKey,
  createListWriter,
  readList,
  saveList,
  LIST_KEY,
  LIST_STORE,
  openListDatabase,
} from "../indexedDbStorage";
import {
  readSyncCheckpoint,
  saveInitialSyncState,
  saveReconciledSyncState,
  saveSyncCheckpoint,
  type SyncCheckpoint,
} from "../syncCheckpoint";
import { createIndexedDbSession } from "../indexedDbSession";
import { createIndexedDbPersistence } from "../indexedDbPersistence";
import { openListSync } from "../listSync";
import { createClient } from "@supabase/supabase-js";
import * as remoteTasks from "../remoteTasks";
import {
  InitialSyncRemoteError,
  prepareInitialSync,
  reviewInitialSync,
  savePreparedInitialSync,
} from "../initializeCloudCheckpoint";

function listValue(search: string): string {
  return JSON.stringify({
    state: {
      items: [],
      focusedIndex: 0,
      history: [],
      filters: { search, showCompleted: true },
    },
    version: 0,
  });
}

function stubInitialSyncChannel(postMessage = vi.fn()) {
  const names: string[] = [];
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
  vi.unstubAllGlobals();
});

it("detects concurrent writes with the same revision", async () => {
  const first = listValue("first");
  const second = listValue("second");

  const results = await Promise.all([
    saveList(null, first),
    saveList(null, second),
  ]);

  expect(results.map((result) => result.status).sort()).toEqual([
    "conflict",
    "saved",
  ]);

  const savedValue = results[0].status === "saved" ? first : second;
  const expected: unknown = JSON.parse(savedValue);
  expect(await readList()).toEqual({ revision: 1, value: expected });
});

it("saves rapid changes from one tab in order", async () => {
  const writer = createListWriter(null);
  const first = listValue("first");
  const second = listValue("second");

  const results = await Promise.all([writer(first), writer(second)]);

  expect(results).toEqual([
    { status: "saved", revision: 1 },
    { status: "saved", revision: 2 },
  ]);
  const expected: unknown = JSON.parse(second);
  expect(await readList()).toEqual({ revision: 2, value: expected });
});

it("rejects invalid saved data", async () => {
  await saveList(null, '{"invalid":true}');

  await expect(readList()).rejects.toThrow("Invalid saved task data");
});

it("blocks queued writes after a conflict", async () => {
  const saved = listValue("saved elsewhere");
  await saveList(null, saved);

  const staleWriter = createListWriter(null);
  const results = await Promise.all([
    staleWriter(listValue("first local change")),
    staleWriter(listValue("second local change")),
  ]);

  expect(results).toEqual([{ status: "conflict" }, { status: "conflict" }]);
  const expected: unknown = JSON.parse(saved);
  expect(await readList()).toEqual({ revision: 1, value: expected });
});

it("prevents stale writes after clearing the list", async () => {
  const writer = createListWriter(null);

  expect(await writer(listValue("saved"))).toEqual({
    status: "saved",
    revision: 1,
  });

  expect(await writer(null)).toEqual({
    status: "saved",
    revision: 2,
  });

  expect(await readList()).toEqual({ revision: 2, value: null });

  expect(await saveList(1, listValue("stale"))).toEqual({
    status: "conflict",
  });

  expect(await saveList(null, listValue("stale"))).toEqual({
    status: "conflict",
  });
});

it("does not adopt a read when a local change happens during it", async () => {
  const session = createIndexedDbSession();
  expect(session.adopt(await session.read())).toBe(true);

  const pendingRead = session.read();
  const pendingWrite = session.save(listValue("local change"));

  const candidate = await pendingRead;
  await expect(pendingWrite).resolves.toEqual({
    status: "saved",
    revision: 1,
  });

  expect(session.adopt(candidate)).toBe(false);
  expect(session.adopt(await session.read())).toBe(true);
});

it("does not adopt remote data after a local conflict", async () => {
  const session = createIndexedDbSession();
  expect(session.adopt(await session.read())).toBe(true);

  await saveList(null, listValue("remote change"));

  await expect(session.save(listValue("local change"))).resolves.toEqual({
    status: "conflict",
  });

  expect(session.adopt(await session.read())).toBe(false);
});

it("loads and saves through the Zustand adapter", async () => {
  const { storage, adoptRead } = createIndexedDbPersistence();

  expect(await storage.getItem("listStore")).toBeNull();
  expect(adoptRead()).toBe(true);

  const value = {
    state: {
      items: [],
      focusedIndex: 0,
      history: [],
      filters: { search: "saved", showCompleted: true },
    },
    version: 0,
  };

  expect(await storage.setItem("listStore", value)).toEqual({
    status: "saved",
    revision: 1,
  });

  expect(await storage.getItem("listStore")).toEqual(value);
  expect(adoptRead()).toBe(true);
});

it("rejects an adapter read made stale by a local save", async () => {
  const { storage, adoptRead } = createIndexedDbPersistence();

  await storage.getItem("listStore");
  expect(adoptRead()).toBe(true);

  const value = {
    state: {
      items: [],
      focusedIndex: 0,
      history: [],
      filters: { search: "local", showCompleted: true },
    },
    version: 0,
  };

  const pendingRead = storage.getItem("listStore");
  const pendingSave = storage.setItem("listStore", value);

  await pendingRead;
  await expect(pendingSave).resolves.toEqual({
    status: "saved",
    revision: 1,
  });

  expect(adoptRead()).toBe(false);

  expect(await storage.getItem("listStore")).toEqual(value);
  expect(adoptRead()).toBe(true);
});

it("keeps guest and account lists independent", async () => {
  const alice = accountListKey("alice");
  const bob = accountListKey("bob");
  const aliceWriter = createListWriter(null, alice);

  expect(await saveList(null, listValue("guest"))).toEqual({
    status: "saved",
    revision: 1,
  });

  expect(await aliceWriter(listValue("alice"))).toEqual({
    status: "saved",
    revision: 1,
  });

  expect(await saveList(null, listValue("bob"), bob)).toEqual({
    status: "saved",
    revision: 1,
  });

  expect(await aliceWriter(listValue("alice updated"))).toEqual({
    status: "saved",
    revision: 2,
  });

  expect(await saveList(1, listValue("stale"), alice)).toEqual({
    status: "conflict",
  });

  expect(await readList()).toMatchObject({
    revision: 1,
    value: { state: { filters: { search: "guest" } } },
  });

  expect(await readList(alice)).toMatchObject({
    revision: 2,
    value: { state: { filters: { search: "alice updated" } } },
  });

  expect(await readList(bob)).toMatchObject({
    revision: 1,
    value: { state: { filters: { search: "bob" } } },
  });
});

it("keeps persistence sessions bound to their own lists", async () => {
  const guest = createIndexedDbPersistence();
  const account = createIndexedDbPersistence(accountListKey("alice"));

  expect(await guest.storage.getItem("listStore")).toBeNull();
  expect(await account.storage.getItem("listStore")).toBeNull();
  expect(guest.adoptRead()).toBe(true);
  expect(account.adoptRead()).toBe(true);

  const guestValue = {
    state: {
      items: [],
      focusedIndex: 0,
      history: [],
      filters: { search: "guest", showCompleted: true },
    },
    version: 0,
  };

  const accountValue = {
    ...guestValue,
    state: {
      ...guestValue.state,
      filters: { search: "account", showCompleted: true },
    },
  };

  expect(
    await Promise.all([
      guest.storage.setItem("listStore", guestValue),
      account.storage.setItem("listStore", accountValue),
    ])
  ).toEqual([
    { status: "saved", revision: 1 },
    { status: "saved", revision: 1 },
  ]);

  expect(await guest.storage.getItem("listStore")).toEqual(guestValue);
  expect(guest.adoptRead()).toBe(true);

  expect(await account.storage.getItem("listStore")).toEqual(accountValue);
  expect(account.adoptRead()).toBe(true);
});

it("notifies only tabs using the same list", async () => {
  const guestUpdates = vi.fn();
  const aliceUpdates = vi.fn();
  const bobUpdates = vi.fn();
  const onError = vi.fn();

  const guestSender = openListSync(vi.fn(), onError);
  const guestReceiver = openListSync(guestUpdates, onError);
  const aliceSender = openListSync(vi.fn(), onError, accountListKey("alice"));
  const aliceReceiver = openListSync(
    aliceUpdates,
    onError,
    accountListKey("alice")
  );
  const bobReceiver = openListSync(bobUpdates, onError, accountListKey("bob"));

  try {
    guestSender.notify();

    await vi.waitFor(() => {
      expect(guestUpdates).toHaveBeenCalledOnce();
    });

    aliceSender.notify();

    await vi.waitFor(() => {
      expect(aliceUpdates).toHaveBeenCalledOnce();
    });

    expect(guestUpdates).toHaveBeenCalledOnce();
    expect(bobUpdates).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  } finally {
    guestSender.close();
    guestReceiver.close();
    aliceSender.close();
    aliceReceiver.close();
    bobReceiver.close();
  }
});

it("tracks reads and unsaved changes until they are resolved", async () => {
  const persistence = createIndexedDbPersistence();

  const read = persistence.storage.getItem("listStore");
  expect(persistence.hasUnsettledWork()).toBe(true);

  await read;
  expect(persistence.hasUnsettledWork()).toBe(true);

  expect(persistence.adoptRead()).toBe(true);
  expect(persistence.hasUnsettledWork()).toBe(false);

  const value = {
    state: {
      items: [],
      focusedIndex: 0,
      history: [],
      filters: { search: "local", showCompleted: true },
    },
    version: 0,
  };

  const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
    throw new Error("Storage unavailable");
  });

  try {
    const failedSave = persistence.storage.setItem("listStore", value);
    expect(persistence.hasUnsettledWork()).toBe(true);

    await expect(failedSave).rejects.toThrow("Storage unavailable");
    expect(persistence.hasUnsettledWork()).toBe(true);

    open.mockRestore();

    const retry = persistence.storage.setItem("listStore", value);
    expect(persistence.hasUnsettledWork()).toBe(true);

    await expect(retry).resolves.toEqual({ status: "saved", revision: 1 });
    expect(persistence.hasUnsettledWork()).toBe(false);
  } finally {
    open.mockRestore();
  }
});

it("stores the sync checkpoint separately for each account", async () => {
  const alice = accountListKey("alice");
  const bob = accountListKey("bob");

  const checkpoint: SyncCheckpoint = {
    snapshot: {
      "task-1": { revision: 2, fingerprint: "sent-version" },
    },
    pending: {
      kind: "delete",
      operationId: "operation-1",
      id: "task-1",
      expectedRevision: 2,
    },
  };

  expect(await readSyncCheckpoint(alice)).toBeNull();

  expect(await saveSyncCheckpoint(alice, null, checkpoint)).toEqual({
    status: "saved",
    revision: 1,
  });

  expect(await readSyncCheckpoint(alice)).toEqual({
    revision: 1,
    value: checkpoint,
  });
  expect(await readSyncCheckpoint(bob)).toBeNull();
});

it("does not let concurrent writes overwrite a checkpoint", async () => {
  const alice = accountListKey("alice");
  const checkpoint: SyncCheckpoint = { snapshot: {}, pending: null };

  const results = await Promise.all([
    saveSyncCheckpoint(alice, null, checkpoint),
    saveSyncCheckpoint(alice, null, checkpoint),
  ]);

  expect(results.map((result) => result.status).sort()).toEqual([
    "conflict",
    "saved",
  ]);
});

it("rejects a checkpoint for the guest workspace", async () => {
  const checkpoint: SyncCheckpoint = { snapshot: {}, pending: null };

  await expect(saveSyncCheckpoint(LIST_KEY, null, checkpoint)).rejects.toThrow(
    "Invalid account"
  );
});

it("rejects a damaged checkpoint without overwriting it", async () => {
  const alice = accountListKey("alice");
  const database = await openListDatabase();

  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(LIST_STORE, "readwrite");

      transaction.objectStore(LIST_STORE).put(
        {
          revision: 1,
          value: {
            snapshot: {
              "task-1": { revision: 0, fingerprint: "sent-version" },
            },
            pending: null,
          },
        },
        `sync-checkpoint:${alice}`
      );

      transaction.oncomplete = () => resolve();
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Test transaction aborted"));
    });
  } finally {
    database.close();
  }

  await expect(readSyncCheckpoint(alice)).rejects.toThrow(
    "Invalid sync checkpoint"
  );

  await expect(
    saveSyncCheckpoint(alice, 1, { snapshot: {}, pending: null })
  ).rejects.toThrow("Invalid sync checkpoint");

  await expect(readSyncCheckpoint(alice)).rejects.toThrow(
    "Invalid sync checkpoint"
  );
  await expect(
    saveInitialSyncState(alice, null, initialSyncList("reconciled"), {})
  ).rejects.toThrow("Invalid sync checkpoint");

  expect(await readList(alice)).toBeNull();
});

function initialSyncList(search: string) {
  return {
    state: {
      items: [],
      focusedIndex: 0,
      history: [],
      filters: { search, showCompleted: true },
    },
    version: 0,
  };
}

it("saves the reconciled list and checkpoint together", async () => {
  const account = accountListKey("alice");
  const list = initialSyncList("reconciled");
  const snapshot = {
    "task-1": { revision: 2, fingerprint: "cloud-version" },
  };

  await saveList(null, listValue("before"), account);

  expect(await saveInitialSyncState(account, 1, list, snapshot)).toEqual({
    status: "saved",
    revision: 2,
  });

  expect(await readList(account)).toEqual({ revision: 2, value: list });
  expect(await readSyncCheckpoint(account)).toEqual({
    revision: 1,
    value: { snapshot, pending: null },
  });
});

it("does not save either record when the list revision is stale", async () => {
  const account = accountListKey("alice");
  const before = initialSyncList("before");

  await saveList(null, JSON.stringify(before), account);

  expect(
    await saveInitialSyncState(account, null, initialSyncList("after"), {})
  ).toEqual({ status: "conflict" });

  expect(await readList(account)).toEqual({ revision: 1, value: before });
  expect(await readSyncCheckpoint(account)).toBeNull();
});

it("does not replace an existing checkpoint", async () => {
  const account = accountListKey("alice");
  const before = initialSyncList("before");
  const checkpoint: SyncCheckpoint = { snapshot: {}, pending: null };

  await saveList(null, JSON.stringify(before), account);
  await saveSyncCheckpoint(account, null, checkpoint);

  expect(
    await saveInitialSyncState(account, 1, initialSyncList("after"), {})
  ).toEqual({ status: "conflict" });

  expect(await readList(account)).toEqual({ revision: 1, value: before });
  expect(await readSyncCheckpoint(account)).toEqual({
    revision: 1,
    value: checkpoint,
  });
});

it("rolls back the list if saving the checkpoint fails", async () => {
  const account = accountListKey("alice");
  const before = initialSyncList("before");

  await saveList(null, JSON.stringify(before), account);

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
      if (key === `sync-checkpoint:${account}`) {
        throw new Error("Checkpoint write failed");
      }

      return originalPut.call(this, value, key);
    });

  try {
    await expect(
      saveInitialSyncState(account, 1, initialSyncList("after"), {})
    ).rejects.toThrow("Checkpoint write failed");
  } finally {
    putSpy.mockRestore();
  }

  expect(await readList(account)).toEqual({ revision: 1, value: before });
  expect(await readSyncCheckpoint(account)).toBeNull();
});

it("does not overwrite a concurrent list update during initial sync", async () => {
  const account = accountListKey("alice");
  const reconciled = initialSyncList("reconciled");
  const otherTab = initialSyncList("other tab");
  const snapshot = {
    "task-1": { revision: 2, fingerprint: "cloud-version" },
  };

  await saveList(null, listValue("before"), account);

  const [syncResult, tabResult] = await Promise.all([
    saveInitialSyncState(account, 1, reconciled, snapshot),
    saveList(1, JSON.stringify(otherTab), account),
  ]);

  expect([syncResult.status, tabResult.status].sort()).toEqual([
    "conflict",
    "saved",
  ]);

  if (syncResult.status === "saved") {
    expect(await readList(account)).toEqual({ revision: 2, value: reconciled });
    expect(await readSyncCheckpoint(account)).toEqual({
      revision: 1,
      value: { snapshot, pending: null },
    });
  } else {
    expect(await readList(account)).toEqual({ revision: 2, value: otherTab });
    expect(await readSyncCheckpoint(account)).toBeNull();
  }
});

it("prepares local and remote tasks without writing", async () => {
  const userId = "alice";
  const account = accountListKey(userId);
  const client = createClient("https://example.test", "test-key");
  const remote = {
    id: "11111111-1111-4111-8111-111111111111",
    text: "Remote task",
    priority: "medium",
    category: "personal",
    due_date: null,
    completed: false,
    completed_at: null,
    time_estimate: null,
    created_at: "2026-01-01T00:00:00.000Z",
    revision: 1,
    deleted_at: null,
  };

  await saveList(null, listValue("local filter"), account);

  const readRemote = vi
    .spyOn(remoteTasks, "readRemoteTasks")
    .mockResolvedValue([remote]);

  try {
    const prepared = await prepareInitialSync(client, userId);

    expect(prepared.localRecord?.revision).toBe(1);
    expect(prepared.localList.state.filters.search).toBe("local filter");
    expect(prepared.result.status).toBe("ready");

    if (prepared.result.status !== "ready") {
      throw new Error("Expected a ready result");
    }

    expect(prepared.result.items.map((item) => item.text)).toEqual([
      "Remote task",
    ]);
    expect(await readList(account)).toEqual(prepared.localRecord);
    expect(await readSyncCheckpoint(account)).toBeNull();
  } finally {
    readRemote.mockRestore();
  }
});

it("does not overwrite a change made while remote tasks are loading", async () => {
  const userId = "alice";
  const account = accountListKey(userId);
  const client = createClient("https://example.test", "test-key");

  await saveList(null, listValue("before"), account);

  const readRemote = vi
    .spyOn(remoteTasks, "readRemoteTasks")
    .mockImplementation(async () => {
      await saveList(1, listValue("other tab"), account);
      return [];
    });

  try {
    const prepared = await prepareInitialSync(client, userId);

    if (prepared.result.status !== "ready") {
      throw new Error("Expected a ready result");
    }

    const reconciled = {
      ...prepared.localList,
      state: {
        ...prepared.localList.state,
        items: prepared.result.items,
        history: prepared.result.history,
      },
    };

    expect(
      await saveInitialSyncState(
        account,
        prepared.localRecord?.revision ?? null,
        reconciled,
        prepared.result.snapshot
      )
    ).toEqual({ status: "conflict" });

    expect((await readList(account))?.value?.state.filters.search).toBe(
      "other tab"
    );
    expect(await readSyncCheckpoint(account)).toBeNull();
  } finally {
    readRemote.mockRestore();
  }
});

it("detects remote changes before saving initial sync", async () => {
  const userId = "alice";
  const account = accountListKey(userId);
  const client = createClient("https://example.test", "test-key");

  const item = {
    id: 1,
    taskIdentity: "11111111-1111-4111-8111-111111111111",
    text: "Original",
    selected: false,
    priority: "medium",
    category: "personal",
    completed: false,
    createdAt: "2026-01-01T00:00:00.000Z",
  };

  const remote = {
    id: item.taskIdentity,
    text: item.text,
    priority: item.priority,
    category: item.category,
    due_date: null,
    completed: false,
    completed_at: null,
    time_estimate: null,
    created_at: item.createdAt,
    revision: 1,
    deleted_at: null,
  };

  await saveList(
    null,
    JSON.stringify({
      state: {
        items: [item],
        focusedIndex: 0,
        history: [],
        filters: { search: "", showCompleted: true },
      },
      version: 0,
    }),
    account
  );

  const readRemote = vi
    .spyOn(remoteTasks, "readRemoteTasks")
    .mockResolvedValueOnce([remote])
    .mockResolvedValueOnce([
      { ...remote, text: "Changed remotely", revision: 2 },
    ]);

  try {
    const prepared = await prepareInitialSync(client, userId);
    expect(prepared.result.status).toBe("ready");

    const reviewed = await reviewInitialSync(client, prepared);

    expect(reviewed.status).toBe("reviewed");
    if (reviewed.status !== "reviewed") {
      throw new Error("Expected reviewed result");
    }

    expect(reviewed.result.status).toBe("conflict");
    expect(await readSyncCheckpoint(account)).toBeNull();
    expect((await readList(account))?.value?.state.items[0].text).toBe(
      "Original"
    );
  } finally {
    readRemote.mockRestore();
  }
});

it("stops reviewing when the local revision changed", async () => {
  const userId = "alice";
  const account = accountListKey(userId);
  const client = createClient("https://example.test", "test-key");

  await saveList(null, listValue("before"), account);

  const readRemote = vi
    .spyOn(remoteTasks, "readRemoteTasks")
    .mockResolvedValue([]);

  try {
    const prepared = await prepareInitialSync(client, userId);
    await saveList(1, listValue("changed"), account);

    expect(await reviewInitialSync(client, prepared)).toEqual({
      status: "local-changed",
    });
    expect(readRemote).toHaveBeenCalledTimes(1);
    expect(await readSyncCheckpoint(account)).toBeNull();
  } finally {
    readRemote.mockRestore();
  }
});

it.each([
  { revision: 2, expected: "ready" },
  { revision: 3, expected: "conflict" },
] as const)(
  "applies a decision only to remote revision 2, not $revision",
  async ({ revision, expected }) => {
    const userId = "alice";
    const account = accountListKey(userId);
    const client = createClient("https://example.test", "test-key");

    const item = {
      id: 1,
      taskIdentity: "11111111-1111-4111-8111-111111111111",
      text: "Local",
      selected: false,
      priority: "medium",
      category: "personal",
      completed: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    const remote = {
      id: item.taskIdentity,
      text: "Cloud",
      priority: item.priority,
      category: item.category,
      due_date: null,
      completed: false,
      completed_at: null,
      time_estimate: null,
      created_at: item.createdAt,
      revision: 2,
      deleted_at: null,
    };

    await saveList(
      null,
      JSON.stringify({
        state: {
          items: [item],
          focusedIndex: 0,
          history: [],
          filters: { search: "", showCompleted: true },
        },
        version: 0,
      }),
      account
    );

    const readRemote = vi
      .spyOn(remoteTasks, "readRemoteTasks")
      .mockResolvedValueOnce([remote])
      .mockResolvedValueOnce([{ ...remote, revision }]);

    try {
      const prepared = await prepareInitialSync(client, userId);
      expect(prepared.result.status).toBe("conflict");

      const reviewed = await reviewInitialSync(
        client,
        prepared,
        new Map([[item.taskIdentity, { choice: "local", remoteRevision: 2 }]])
      );

      expect(reviewed.status).toBe("reviewed");
      if (reviewed.status !== "reviewed") {
        throw new Error("Expected reviewed result");
      }

      expect(reviewed.result.status).toBe(expected);
      if (reviewed.result.status === "ready") {
        expect(reviewed.result.items[0].text).toBe("Local");
      }

      expect(await readSyncCheckpoint(account)).toBeNull();
    } finally {
      readRemote.mockRestore();
    }
  }
);

it("saves the reviewed tasks and checkpoint together", async () => {
  const channel = stubInitialSyncChannel();
  const userId = "alice";
  const account = accountListKey(userId);
  const client = createClient("https://example.test", "test-key", {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const remote = {
    id: "11111111-1111-4111-8111-111111111111",
    text: "Remote task",
    priority: "medium",
    category: "personal",
    due_date: null,
    completed: false,
    completed_at: null,
    time_estimate: null,
    created_at: "2026-01-01T00:00:00.000Z",
    revision: 1,
    deleted_at: null,
  };

  await saveList(null, listValue("filter"), account);

  const readRemote = vi
    .spyOn(remoteTasks, "readRemoteTasks")
    .mockResolvedValue([remote]);

  try {
    const prepared = await prepareInitialSync(client, userId);

    expect(
      await savePreparedInitialSync(
        client,
        prepared,
        new AbortController().signal
      )
    ).toEqual({
      status: "saved",
      revision: 2,
    });

    const list = await readList(account);
    expect(list?.value?.state.items[0].text).toBe("Remote task");
    expect(list?.value?.state.filters.search).toBe("filter");

    const checkpoint = await readSyncCheckpoint(account);
    expect(checkpoint?.value.pending).toBeNull();
    expect(checkpoint?.value.snapshot[remote.id]?.revision).toBe(1);
    expect(channel.names).toEqual(["text-list-app:account:alice"]);
    expect(channel.postMessage).toHaveBeenCalledWith("list-updated");
    expect(channel.close).toHaveBeenCalledOnce();
  } finally {
    readRemote.mockRestore();
  }
});

it("does not save when another tab writes during the remote reread", async () => {
  const channel = stubInitialSyncChannel();
  const userId = "alice";
  const account = accountListKey(userId);
  const client = createClient("https://example.test", "test-key", {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  await saveList(null, listValue("before"), account);

  const readRemote = vi
    .spyOn(remoteTasks, "readRemoteTasks")
    .mockResolvedValueOnce([])
    .mockImplementationOnce(async () => {
      await saveList(1, listValue("other tab"), account);
      return [];
    });

  try {
    const prepared = await prepareInitialSync(client, userId);

    expect(
      await savePreparedInitialSync(
        client,
        prepared,
        new AbortController().signal
      )
    ).toEqual({
      status: "storage-conflict",
    });
    expect((await readList(account))?.value?.state.filters.search).toBe(
      "other tab"
    );
    expect(await readSyncCheckpoint(account)).toBeNull();
    expect(channel.postMessage).not.toHaveBeenCalled();
    expect(channel.close).toHaveBeenCalledOnce();
  } finally {
    readRemote.mockRestore();
  }
});

it("reports notification failure after the initial sync was saved", async () => {
  const userId = "alice";
  const account = accountListKey(userId);
  const client = createClient("https://example.test", "test-key", {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const channel = stubInitialSyncChannel(
    vi.fn(() => {
      throw new Error("Channel failed");
    })
  );

  const readRemote = vi
    .spyOn(remoteTasks, "readRemoteTasks")
    .mockResolvedValue([]);

  try {
    const prepared = await prepareInitialSync(client, userId);

    await expect(
      savePreparedInitialSync(client, prepared, new AbortController().signal)
    ).rejects.toThrow("Initial sync was saved");

    expect(await readList(account)).not.toBeNull();
    expect(await readSyncCheckpoint(account)).not.toBeNull();
    expect(channel.close).toHaveBeenCalledOnce();
  } finally {
    readRemote.mockRestore();
  }
});

it("preserves local data when the remote reread fails", async () => {
  const userId = "alice";
  const account = accountListKey(userId);
  const client = createClient("https://example.test", "test-key", {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  const networkError = new Error("Network unavailable");

  await saveList(null, listValue("local"), account);
  const original = await readList(account);

  const readRemote = vi
    .spyOn(remoteTasks, "readRemoteTasks")
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(networkError);

  try {
    const prepared = await prepareInitialSync(client, userId);
    const saving = savePreparedInitialSync(
      client,
      prepared,
      new AbortController().signal
    );

    await expect(saving).rejects.toBeInstanceOf(InitialSyncRemoteError);
    await expect(saving).rejects.toMatchObject({ cause: networkError });
    expect(await readList(account)).toEqual(original);
    expect(await readSyncCheckpoint(account)).toBeNull();
  } finally {
    readRemote.mockRestore();
  }
});

it("preserves cancellation during the initial remote read", async () => {
  const userId = "alice";
  const client = createClient("https://example.test", "test-key", {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  const controller = new AbortController();

  const readRemote = vi
    .spyOn(remoteTasks, "readRemoteTasks")
    .mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      controller.abort();
      throw new Error("Request cancelled");
    });

  try {
    await expect(
      prepareInitialSync(client, userId, controller.signal)
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(await readSyncCheckpoint(accountListKey(userId))).toBeNull();
  } finally {
    readRemote.mockRestore();
  }
});

it("saves a reconciled list and existing checkpoint atomically", async () => {
  const account = accountListKey("alice");
  const list = initialSyncList("after");
  const snapshot = { task: { revision: 2, fingerprint: "remote" } };

  await saveList(null, listValue("before"), account);
  await saveSyncCheckpoint(account, null, { snapshot: {}, pending: null });

  expect(await saveReconciledSyncState(account, 1, 1, list, snapshot)).toEqual({
    status: "saved",
    revision: 2,
  });
  expect(await readList(account)).toEqual({ revision: 2, value: list });
  expect(await readSyncCheckpoint(account)).toEqual({
    revision: 2,
    value: { snapshot, pending: null },
  });
});

it.each(["list", "checkpoint", "pending"] as const)(
  "preserves both records when %s prevents reconciliation",
  async (reason) => {
    const account = accountListKey("alice");
    const before = initialSyncList("before");
    const checkpoint: SyncCheckpoint = {
      snapshot: {},
      pending:
        reason === "pending"
          ? {
              kind: "delete",
              operationId: "operation-1",
              id: "task-1",
              expectedRevision: 1,
            }
          : null,
    };

    await saveList(null, JSON.stringify(before), account);
    await saveSyncCheckpoint(account, null, checkpoint);

    expect(
      await saveReconciledSyncState(
        account,
        reason === "list" ? 2 : 1,
        reason === "checkpoint" ? 2 : 1,
        initialSyncList("after"),
        {}
      )
    ).toEqual({ status: "conflict" });

    expect(await readList(account)).toEqual({ revision: 1, value: before });
    expect(await readSyncCheckpoint(account)).toEqual({
      revision: 1,
      value: checkpoint,
    });
  }
);

it("rolls back reconciliation when checkpoint saving fails", async () => {
  const account = accountListKey("alice");
  const before = initialSyncList("before");
  const checkpoint: SyncCheckpoint = { snapshot: {}, pending: null };

  await saveList(null, JSON.stringify(before), account);
  await saveSyncCheckpoint(account, null, checkpoint);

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
      if (key === `sync-checkpoint:${account}`) {
        throw new Error("Checkpoint write failed");
      }
      return originalPut.call(this, value, key);
    });

  try {
    await expect(
      saveReconciledSyncState(account, 1, 1, initialSyncList("after"), {})
    ).rejects.toThrow("Checkpoint write failed");
  } finally {
    putSpy.mockRestore();
  }

  expect(await readList(account)).toEqual({ revision: 1, value: before });
  expect(await readSyncCheckpoint(account)).toEqual({
    revision: 1,
    value: checkpoint,
  });
});

it("rolls back reconciliation when cancelled during the transaction", async () => {
  const account = accountListKey("alice");
  const before = initialSyncList("before");
  const checkpoint: SyncCheckpoint = { snapshot: {}, pending: null };
  const controller = new AbortController();
  const reason = new Error("Cancelled");

  await saveList(null, JSON.stringify(before), account);
  await saveSyncCheckpoint(account, null, checkpoint);

  const descriptor = Object.getOwnPropertyDescriptor(
    IDBObjectStore.prototype,
    "put"
  );
  if (!descriptor || typeof descriptor.value !== "function") {
    throw new Error("IndexedDB put method unavailable");
  }
  const originalPut = descriptor.value as IDBObjectStore["put"];

  const spy = vi
    .spyOn(IDBObjectStore.prototype, "put")
    .mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey
    ) {
      const request = originalPut.call(this, value, key);
      if (key === account) controller.abort(reason);
      return request;
    });

  try {
    await expect(
      saveReconciledSyncState(
        account,
        1,
        1,
        initialSyncList("after"),
        {},
        controller.signal
      )
    ).rejects.toBe(reason);
  } finally {
    spy.mockRestore();
  }

  expect(await readList(account)).toEqual({ revision: 1, value: before });
  expect(await readSyncCheckpoint(account)).toEqual({
    revision: 1,
    value: checkpoint,
  });
});
