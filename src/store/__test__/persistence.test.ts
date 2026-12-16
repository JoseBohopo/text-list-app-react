import { expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";

it("protects saved data when reading fails", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());

  try {
    const { saveList, readList } = await import("../indexedDbStorage");
    const saved = {
      state: {
        items: [],
        focusedIndex: 0,
        history: [],
        filters: { search: "", showCompleted: true },
      },
      version: 0,
    };

    await saveList(null, JSON.stringify(saved));

    const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      throw new Error("Storage unavailable");
    });

    const { useListStore } = await import("../useListStore");
    const { usePersistenceStatus } = await import("../usePersistenceStatus");

    await useListStore.persist.rehydrate();

    expect(open).toHaveBeenCalledOnce();
    open.mockRestore();

    expect(usePersistenceStatus.getState().status).toBe("read-error");

    useListStore.getState().addItem("New task");

    expect(useListStore.getState().items[0].text).toBe("New task");
    expect(usePersistenceStatus.getState().status).toBe("read-error");
    expect(await readList()).toEqual({ revision: 1, value: saved });
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

const validItem = {
  id: 1,
  text: "Saved task",
  selected: false,
  priority: "medium",
  category: "personal",
  completed: false,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const validState = {
  items: [validItem],
  focusedIndex: 0,
  history: [],
  filters: { search: "", showCompleted: true },
};

it.each([
  {
    description: "items is null",
    saved: JSON.stringify({
      state: { ...validState, items: null },
      version: 0,
    }),
  },
  {
    description: "task text is invalid",
    saved: JSON.stringify({
      state: { ...validState, items: [{ ...validItem, text: null }] },
      version: 0,
    }),
  },
  {
    description: "history is invalid",
    saved: JSON.stringify({
      state: { ...validState, history: [{ items: null, focusedIndex: 0 }] },
      version: 0,
    }),
  },
  {
    description: "filters are invalid",
    saved: JSON.stringify({
      state: { ...validState, filters: { search: null, showCompleted: true } },
      version: 0,
    }),
  },
  {
    description: "the version is unsupported",
    saved: JSON.stringify({ state: validState, version: 1 }),
  },
  { description: "the JSON is null", saved: "null" },
  {
    description: "the JSON is malformed",
    saved: "{",
  },
  {
    description: "task IDs are duplicated",
    saved: JSON.stringify({
      state: { ...validState, items: [validItem, validItem] },
      version: 0,
    }),
  },
  {
    description: "a task has an invalid priority",
    saved: JSON.stringify({
      state: { ...validState, items: [{ ...validItem, priority: "urgent" }] },
      version: 0,
    }),
  },
  {
    description: "the state contains an unexpected action",
    saved: JSON.stringify({
      state: { ...validState, addItem: "invalid" },
      version: 0,
    }),
  },
])("protects saved data when $description", async ({ saved }) => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());

  try {
    const { saveList, readList, openListDatabase, LIST_KEY, LIST_STORE } =
      await import("../indexedDbStorage");

    expect(await saveList(null, saved)).toEqual({
      status: "saved",
      revision: 1,
    });

    if (saved === "{") {
      await expect(readList()).rejects.toBeInstanceOf(SyntaxError);
    } else {
      await expect(readList()).rejects.toThrow("Invalid saved task data");
    }

    const { useListStore } = await import("../useListStore");
    const { usePersistenceStatus } = await import("../usePersistenceStatus");

    await useListStore.persist.rehydrate();

    expect(usePersistenceStatus.getState().status).toBe("read-error");
    expect(useListStore.getState().items).toEqual([]);

    useListStore.getState().addItem("New task");

    const database = await openListDatabase();

    try {
      const record = await new Promise<unknown>((resolve, reject) => {
        const transaction = database.transaction(LIST_STORE, "readonly");
        const request: IDBRequest<unknown> = transaction
          .objectStore(LIST_STORE)
          .get(LIST_KEY);

        let result: unknown;

        request.onsuccess = () => {
          result = request.result;
        };
        transaction.oncomplete = () => resolve(result);
        transaction.onabort = () => {
          reject(transaction.error ?? new Error("Task read aborted"));
        };
      });

      expect(record).toEqual({ revision: 1, value: saved });
    } finally {
      database.close();
    }
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("loads valid saved tasks and allows further changes", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());

  try {
    const { saveList, readList } = await import("../indexedDbStorage");

    expect(
      await saveList(null, JSON.stringify({ state: validState, version: 0 }))
    ).toEqual({ status: "saved", revision: 1 });

    const { useListStore } = await import("../useListStore");
    const { usePersistenceStatus } = await import("../usePersistenceStatus");

    await useListStore.persist.rehydrate();

    expect(usePersistenceStatus.getState().status).toBe("ok");
    expect(useListStore.getState().items).toEqual([validItem]);

    useListStore.getState().addItem("New task");

    await vi.waitFor(() => {
      expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
      expect(usePersistenceStatus.getState().status).toBe("ok");
    });

    expect(await readList()).toMatchObject({
      revision: 2,
      value: {
        state: {
          items: [{ text: "Saved task" }, { text: "New task" }],
        },
      },
    });
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("loads the selected account without changing the guest list", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());

  try {
    const { accountListKey, readList, saveList } =
      await import("../indexedDbStorage");
    const accountKey = accountListKey("user-1");

    const guest = {
      state: {
        ...validState,
        items: [{ ...validItem, text: "Guest task" }],
      },
      version: 0,
    };
    const account = {
      state: {
        ...validState,
        items: [{ ...validItem, text: "Account task" }],
      },
      version: 0,
    };

    await saveList(null, JSON.stringify(guest));
    await saveList(null, JSON.stringify(account), accountKey);

    const { configureInitialWorkspace, useListStore } =
      await import("../useListStore");

    configureInitialWorkspace(accountKey);

    const hydration = useListStore.persist.rehydrate();

    expect(() => configureInitialWorkspace(accountKey)).toThrow(
      "Cannot change task workspace after initialization"
    );

    await hydration;

    expect(useListStore.getState().items[0].text).toBe("Account task");
    expect(await readList()).toEqual({ revision: 1, value: guest });
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("detects unresolved workspace work before changing accounts", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());

  try {
    const { hasUnsettledWorkspace, useListStore } =
      await import("../useListStore");
    const { usePersistenceStatus } = await import("../usePersistenceStatus");

    const hydration = useListStore.persist.rehydrate();
    expect(hasUnsettledWorkspace()).toBe(true);

    await hydration;
    expect(hasUnsettledWorkspace()).toBe(false);

    const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      throw new Error("Storage unavailable");
    });

    try {
      useListStore.getState().addItem("First task");
      expect(hasUnsettledWorkspace()).toBe(true);

      await vi.waitFor(() => {
        expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
        expect(usePersistenceStatus.getState().status).toBe("write-error");
      });

      expect(hasUnsettledWorkspace()).toBe(true);
      open.mockRestore();

      useListStore.getState().addItem("Second task");

      await vi.waitFor(() => {
        expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
        expect(usePersistenceStatus.getState().status).toBe("ok");
      });

      expect(hasUnsettledWorkspace()).toBe(false);
    } finally {
      open.mockRestore();
    }
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("initializes the selected workspace only once", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());

  try {
    const { accountListKey, LIST_KEY, saveList } =
      await import("../indexedDbStorage");
    const accountKey = accountListKey("user-1");

    await saveList(
      null,
      JSON.stringify({
        state: {
          ...validState,
          items: [{ ...validItem, text: "Account task" }],
        },
        version: 0,
      }),
      accountKey
    );

    const { initializeWorkspace, useListStore } =
      await import("../useListStore");

    const first = initializeWorkspace(accountKey);
    const second = initializeWorkspace(accountKey);

    expect(second).toBe(first);
    await expect(initializeWorkspace(LIST_KEY)).rejects.toThrow(
      "A different task workspace has already been selected"
    );

    await first;

    expect(useListStore.getState().items[0].text).toBe("Account task");
    expect(initializeWorkspace(accountKey)).toBe(first);

    await expect(initializeWorkspace(LIST_KEY)).rejects.toThrow(
      "A different task workspace has already been selected"
    );
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("reports an initialization read failure", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());

  try {
    const { LIST_KEY } = await import("../indexedDbStorage");
    const { initializeWorkspace } = await import("../useListStore");
    const { usePersistenceStatus } = await import("../usePersistenceStatus");

    vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      throw new Error("Storage unavailable");
    });

    await expect(initializeWorkspace(LIST_KEY)).rejects.toThrow(
      "Could not load the task workspace"
    );
    expect(usePersistenceStatus.getState().status).toBe("read-error");
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("initializes successfully when a refresh starts immediately after loading", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());

  let refresh: Promise<void> | undefined;
  let stopListening: (() => void) | undefined;

  try {
    const { LIST_KEY } = await import("../indexedDbStorage");
    const { initializeWorkspace, useListStore } =
      await import("../useListStore");

    let refreshStarted = false;

    stopListening = useListStore.persist.onFinishHydration(() => {
      if (refreshStarted) return;

      refreshStarted = true;
      refresh = Promise.resolve(useListStore.persist.rehydrate());
    });

    await expect(initializeWorkspace(LIST_KEY)).resolves.toBeUndefined();
    expect(refreshStarted).toBe(true);
  } finally {
    stopListening?.();
    await refresh;
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("reports a refresh failure during initialization", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());

  let refresh: Promise<void> | undefined;
  let stopListening: (() => void) | undefined;

  try {
    const { LIST_KEY } = await import("../indexedDbStorage");
    const { initializeWorkspace, useListStore } =
      await import("../useListStore");
    const { usePersistenceStatus } = await import("../usePersistenceStatus");

    const open = vi.spyOn(indexedDB, "open");
    let refreshStarted = false;

    stopListening = useListStore.persist.onFinishHydration(() => {
      if (refreshStarted) return;
      refreshStarted = true;

      open.mockImplementationOnce(() => {
        throw new Error("Storage unavailable");
      });
      refresh = Promise.resolve(useListStore.persist.rehydrate());
    });

    await expect(initializeWorkspace(LIST_KEY)).rejects.toThrow(
      "Could not load the task workspace"
    );
    expect(refreshStarted).toBe(true);
    expect(usePersistenceStatus.getState().status).toBe("read-error");
  } finally {
    stopListening?.();
    await refresh;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("waits for pending writes and reports their final status", async () => {
  vi.resetModules();

  try {
    const { usePersistenceStatus, waitForPendingWrites } =
      await import("../usePersistenceStatus");

    expect(await waitForPendingWrites()).toBe("ok");

    usePersistenceStatus.getState().setPendingWrites(2);

    const completed = vi.fn();
    const waiting = waitForPendingWrites();
    void waiting.then(completed);

    usePersistenceStatus.getState().setStatus("write-error");
    usePersistenceStatus.getState().setPendingWrites(1);

    await Promise.resolve();
    expect(completed).not.toHaveBeenCalled();

    usePersistenceStatus.getState().setPendingWrites(0);

    expect(await waiting).toBe("write-error");
  } finally {
    vi.resetModules();
  }
});

it("allows new edits to be undone after account migration", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());

  try {
    const { accountListKey, readList, saveList } =
      await import("../indexedDbStorage");
    const { migrateAccountIdentities } =
      await import("../accountIdentityMigration");

    const account = accountListKey("alice");
    const original = {
      state: {
        ...validState,
        items: [{ ...validItem, text: "Tarea actual" }],
        history: [
          {
            items: [{ ...validItem, text: "Tarea anterior" }],
            focusedIndex: 0,
          },
        ],
      },
      version: 0,
    };

    await saveList(null, JSON.stringify(original), account);
    await migrateAccountIdentities(account);

    const { initializeWorkspace, useListStore } =
      await import("../useListStore");
    const { usePersistenceStatus } = await import("../usePersistenceStatus");

    await initializeWorkspace(account);

    const migratedTask = useListStore.getState().items[0];

    expect(migratedTask.text).toBe("Tarea actual");
    expect(migratedTask.taskIdentity).toBeTypeOf("string");
    expect(useListStore.getState().undo()).toBe(false);

    useListStore.getState().updateItem(migratedTask.id, {
      text: "Nueva edición",
    });

    expect(useListStore.getState().undo()).toBe(true);
    expect(useListStore.getState().items[0]).toEqual(migratedTask);

    await vi.waitFor(() => {
      expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
      expect(usePersistenceStatus.getState().status).toBe("ok");
    });

    const saved = await readList(account);
    expect(saved?.value?.state.items).toEqual([migratedTask]);
    expect(saved?.value?.state.history).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("does not initialize sync over an unsaved workspace", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage = null;
      onmessageerror = null;
      postMessage() {}
      close() {}
    }
  );

  vi.spyOn(console, "error").mockImplementation(() => {});

  try {
    const { createClient } = await import("@supabase/supabase-js");
    const { accountListKey, readList } = await import("../indexedDbStorage");
    const { readSyncCheckpoint } = await import("../syncCheckpoint");
    const { initializeWorkspace, useListStore } =
      await import("../useListStore");
    const { waitForPendingWrites } = await import("../usePersistenceStatus");
    const remoteTasks = await import("../remoteTasks");
    const { prepareInitialSync, savePreparedInitialSync } =
      await import("../initializeCloudCheckpoint");

    const userId = "alice";
    const account = accountListKey(userId);
    const client = createClient("https://example.test", "test-key", {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });

    await initializeWorkspace(account);

    const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      throw new Error("Storage unavailable");
    });

    useListStore.getState().addItem("Unsaved task");
    expect(await waitForPendingWrites()).toBe("write-error");
    open.mockRestore();

    vi.spyOn(remoteTasks, "readRemoteTasks").mockResolvedValue([]);
    const prepared = await prepareInitialSync(client, userId);

    await expect(
      savePreparedInitialSync(client, prepared, new AbortController().signal)
    ).rejects.toThrow("Cannot initialize sync while workspace is active");

    expect(useListStore.getState().items[0].text).toBe("Unsaved task");
    expect(await readList(account)).toBeNull();
    expect(await readSyncCheckpoint(account)).toBeNull();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("waits to initialize the workspace until initial sync finishes", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage = null;
      onmessageerror = null;
      postMessage() {}
      close() {}
    }
  );

  let releaseRemote = () => {};
  let saving: Promise<unknown> | undefined;

  try {
    const { createClient } = await import("@supabase/supabase-js");
    const { accountListKey } = await import("../indexedDbStorage");
    const { initializeWorkspace } = await import("../useListStore");
    const remoteTasks = await import("../remoteTasks");
    const { prepareInitialSync, savePreparedInitialSync } =
      await import("../initializeCloudCheckpoint");

    const userId = "alice";
    const account = accountListKey(userId);
    const client = createClient("https://example.test", "test-key", {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });

    const remoteWait = new Promise<void>((resolve) => {
      releaseRemote = resolve;
    });

    const readRemote = vi
      .spyOn(remoteTasks, "readRemoteTasks")
      .mockResolvedValueOnce([])
      .mockImplementationOnce(async () => {
        await remoteWait;
        return [];
      });

    const prepared = await prepareInitialSync(client, userId);
    saving = savePreparedInitialSync(
      client,
      prepared,
      new AbortController().signal
    );

    await vi.waitFor(() => {
      expect(readRemote).toHaveBeenCalledTimes(2);
    });

    await expect(initializeWorkspace(account)).rejects.toThrow(
      "Cannot initialize workspace while initial sync is running"
    );

    releaseRemote();
    await expect(saving).resolves.toMatchObject({ status: "saved" });
    await expect(initializeWorkspace(account)).resolves.toBeUndefined();
  } finally {
    releaseRemote();
    await Promise.allSettled(saving ? [saving] : []);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("preserves edits made during an initial sync retry", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage = null;
      onmessageerror = null;
      postMessage() {}
      close() {}
    }
  );

  let releaseRemote = () => {};
  let saving: Promise<unknown> | undefined;

  try {
    const { createClient } = await import("@supabase/supabase-js");
    const { accountListKey, readList } = await import("../indexedDbStorage");
    const { readSyncCheckpoint } = await import("../syncCheckpoint");
    const { initializeWorkspace, useListStore } =
      await import("../useListStore");
    const { waitForPendingWrites } = await import("../usePersistenceStatus");
    const remoteTasks = await import("../remoteTasks");
    const { prepareInitialSync, savePreparedInitialSync } =
      await import("../initializeCloudCheckpoint");

    const userId = "alice";
    const account = accountListKey(userId);
    const client = createClient("https://example.test", "test-key", {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });

    await initializeWorkspace(account);

    const remoteWait = new Promise<void>((resolve) => {
      releaseRemote = resolve;
    });

    const readRemote = vi
      .spyOn(remoteTasks, "readRemoteTasks")
      .mockResolvedValueOnce([])
      .mockImplementationOnce(async () => {
        await remoteWait;
        return [];
      });

    const prepared = await prepareInitialSync(client, userId);
    saving = savePreparedInitialSync(
      client,
      prepared,
      new AbortController().signal
    );
    void saving.catch(() => {});

    await vi.waitFor(() => {
      expect(readRemote).toHaveBeenCalledTimes(2);
    });

    useListStore.getState().addItem("Edit during retry");
    expect(await waitForPendingWrites()).toBe("ok");

    releaseRemote();

    await expect(saving).resolves.toEqual({ status: "storage-conflict" });
    expect(useListStore.getState().items[0].text).toBe("Edit during retry");
    expect((await readList(account))?.value?.state.items[0].text).toBe(
      "Edit during retry"
    );
    expect(await readSyncCheckpoint(account)).toBeNull();
  } finally {
    releaseRemote();
    await Promise.allSettled(saving ? [saving] : []);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("adopts the saved revision after an initial sync retry", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage = null;
      onmessageerror = null;
      postMessage() {}
      close() {}
    }
  );

  try {
    const { createClient } = await import("@supabase/supabase-js");
    const { accountListKey, readList } = await import("../indexedDbStorage");
    const { initializeWorkspace, useListStore } =
      await import("../useListStore");
    const { waitForPendingWrites } = await import("../usePersistenceStatus");
    const remoteTasks = await import("../remoteTasks");
    const { prepareInitialSync, savePreparedInitialSync } =
      await import("../initializeCloudCheckpoint");

    const userId = "alice";
    const account = accountListKey(userId);
    const client = createClient("https://example.test", "test-key", {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });

    vi.spyOn(remoteTasks, "readRemoteTasks").mockResolvedValue([
      {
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
      },
    ]);

    await initializeWorkspace(account);
    const prepared = await prepareInitialSync(client, userId);

    await expect(
      savePreparedInitialSync(client, prepared, new AbortController().signal)
    ).resolves.toMatchObject({ status: "saved" });

    expect(useListStore.getState().items[0].text).toBe("Remote task");

    useListStore.getState().addItem("Next edit");
    expect(await waitForPendingWrites()).toBe("ok");
    expect(
      (await readList(account))?.value?.state.items.map((item) => item.text)
    ).toEqual(["Remote task", "Next edit"]);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("adopts a remote edit and saves the next local edit", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage = null;
      onmessageerror = null;
      postMessage() {}
      close() {}
    }
  );

  try {
    const { createClient } = await import("@supabase/supabase-js");
    const { accountListKey, readList, saveList } =
      await import("../indexedDbStorage");
    const { saveSyncCheckpoint, readSyncCheckpoint } =
      await import("../syncCheckpoint");
    const { fingerprintOf } = await import("../syncPlan");
    const { initializeWorkspace, useListStore } =
      await import("../useListStore");
    const { waitForPendingWrites } = await import("../usePersistenceStatus");
    const remoteTasks = await import("../remoteTasks");
    const supabase = await import("../../utils/supabase");
    const { reconcileAccountTasks } = await import("../cloudSyncCoordinator");

    const userId = "alice";
    const account = accountListKey(userId);
    const saved = {
      id: 1,
      taskIdentity: "11111111-1111-4111-8111-111111111111",
      text: "Original",
      selected: false,
      priority: "medium" as const,
      category: "personal" as const,
      completed: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    await saveList(
      null,
      JSON.stringify({
        state: {
          items: [saved],
          focusedIndex: 0,
          history: [],
          filters: { search: "", showCompleted: true },
        },
        version: 0,
      }),
      account
    );
    await saveSyncCheckpoint(account, null, {
      snapshot: {
        [saved.taskIdentity]: {
          revision: 1,
          fingerprint: fingerprintOf(saved),
        },
      },
      pending: null,
    });

    const client = createClient("https://example.test", "test-key", {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    vi.spyOn(supabase, "getSupabaseClient").mockReturnValue(client);
    vi.spyOn(remoteTasks, "readRemoteTasks").mockResolvedValue([
      {
        ...remoteTasks.toRemoteTask(saved),
        text: "Remote edit",
        revision: 2,
        deleted_at: null,
      },
    ]);

    await initializeWorkspace(account);
    await reconcileAccountTasks(userId, new AbortController().signal);

    expect(useListStore.getState().items[0].text).toBe("Remote edit");
    expect(
      (await readSyncCheckpoint(account))?.value.snapshot[saved.taskIdentity]
        .revision
    ).toBe(2);

    const listBefore = await readList(account);
    const checkpointBefore = await readSyncCheckpoint(account);

    await reconcileAccountTasks(userId, new AbortController().signal);

    expect(await readList(account)).toEqual(listBefore);
    expect(await readSyncCheckpoint(account)).toEqual(checkpointBefore);

    useListStore.getState().addItem("Next edit");
    expect(await waitForPendingWrites()).toBe("ok");
    expect(
      (await readList(account))?.value?.state.items.map((item) => item.text)
    ).toEqual(["Remote edit", "Next edit"]);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("preserves an edit made during cloud reconciliation", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage = null;
      onmessageerror = null;
      postMessage() {}
      close() {}
    }
  );

  let releaseRemote = () => {};
  let reconciliation: Promise<void> | undefined;

  try {
    const { createClient } = await import("@supabase/supabase-js");
    const { accountListKey, readList, saveList } =
      await import("../indexedDbStorage");
    const { readSyncCheckpoint, saveSyncCheckpoint } =
      await import("../syncCheckpoint");
    const { initializeWorkspace, useListStore } =
      await import("../useListStore");
    const { waitForPendingWrites } = await import("../usePersistenceStatus");
    const remoteTasks = await import("../remoteTasks");
    const supabase = await import("../../utils/supabase");
    const { reconcileAccountTasks } = await import("../cloudSyncCoordinator");

    const userId = "alice";
    const account = accountListKey(userId);

    await saveList(
      null,
      JSON.stringify({
        state: {
          items: [],
          focusedIndex: 0,
          history: [],
          filters: { search: "", showCompleted: true },
        },
        version: 0,
      }),
      account
    );
    await saveSyncCheckpoint(account, null, { snapshot: {}, pending: null });
    await initializeWorkspace(account);

    const client = createClient("https://example.test", "test-key", {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    vi.spyOn(supabase, "getSupabaseClient").mockReturnValue(client);

    const remoteWait = new Promise<void>((resolve) => {
      releaseRemote = resolve;
    });
    const readRemote = vi
      .spyOn(remoteTasks, "readRemoteTasks")
      .mockImplementation(async () => {
        await remoteWait;
        return [];
      });

    reconciliation = reconcileAccountTasks(
      userId,
      new AbortController().signal
    );
    void reconciliation.catch(() => {});

    await vi.waitFor(() => expect(readRemote).toHaveBeenCalledOnce());
    useListStore.getState().addItem("Concurrent edit");
    expect(await waitForPendingWrites()).toBe("ok");

    releaseRemote();

    await expect(reconciliation).rejects.toThrow(
      "Workspace or checkpoint changed during synchronization"
    );
    expect(useListStore.getState().items[0].text).toBe("Concurrent edit");
    expect((await readList(account))?.value?.state.items[0].text).toBe(
      "Concurrent edit"
    );
    expect((await readSyncCheckpoint(account))?.revision).toBe(1);
  } finally {
    releaseRemote();
    await Promise.allSettled(reconciliation ? [reconciliation] : []);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("sends multiple local tasks in sequential sync steps", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage = null;
      onmessageerror = null;
      postMessage() {}
      close() {}
    }
  );

  try {
    const { createClient } = await import("@supabase/supabase-js");
    const { accountListKey, saveList } = await import("../indexedDbStorage");
    const { readSyncCheckpoint, saveSyncCheckpoint } =
      await import("../syncCheckpoint");
    const { initializeWorkspace, useListStore } =
      await import("../useListStore");
    const { waitForPendingWrites } = await import("../usePersistenceStatus");
    const remoteTasks = await import("../remoteTasks");
    const supabase = await import("../../utils/supabase");
    const { synchronizeAccount, waitForAccountSynchronization } =
      await import("../cloudSyncCoordinator");

    const userId = "alice";
    const account = accountListKey(userId);

    await saveList(
      null,
      JSON.stringify({
        state: {
          items: [],
          focusedIndex: 0,
          history: [],
          filters: { search: "", showCompleted: true },
        },
        version: 0,
      }),
      account
    );
    await saveSyncCheckpoint(account, null, { snapshot: {}, pending: null });

    const client = createClient("https://example.test", "test-key", {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });

    const cloudRows: Awaited<ReturnType<typeof remoteTasks.readRemoteTasks>> =
      [];

    vi.spyOn(supabase, "getSupabaseClient").mockReturnValue(client);
    vi.spyOn(remoteTasks, "readRemoteTasks").mockImplementation(() =>
      Promise.resolve([...cloudRows])
    );

    vi.spyOn(remoteTasks, "readRemoteTask").mockImplementation(
      (_client, _userId, id) =>
        Promise.resolve(cloudRows.find((row) => row.id === id) ?? null)
    );

    let loseResponse = true;

    const insertRemote = vi
      .spyOn(remoteTasks, "insertRemoteTask")
      .mockImplementation((_client, _userId, payload) => {
        const saved = { ...payload, revision: 1, deleted_at: null };
        cloudRows.push(saved);

        if (loseResponse) {
          loseResponse = false;
          return Promise.reject(new Error("Response lost"));
        }

        return Promise.resolve(saved);
      });

    await initializeWorkspace(account);
    useListStore.getState().addItem("First");
    useListStore.getState().addItem("Second");
    expect(await waitForPendingWrites()).toBe("ok");

    const signal = new AbortController().signal;

    await expect(synchronizeAccount(userId, signal)).rejects.toThrow(
      "Response lost"
    );
    expect((await readSyncCheckpoint(account))?.value.pending).toMatchObject({
      kind: "create",
    });

    const controller = new AbortController();

    vi.mocked(remoteTasks.readRemoteTask).mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve(cloudRows[0] ?? null);
    });

    await expect(
      synchronizeAccount(userId, controller.signal)
    ).rejects.toMatchObject({ name: "AbortError" });

    expect((await readSyncCheckpoint(account))?.value.pending).toMatchObject({
      kind: "create",
    });
    expect(insertRemote).toHaveBeenCalledOnce();

    let releaseRead = () => {};
    let markStarted = () => {};

    const readStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const readWait = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });

    vi.mocked(remoteTasks.readRemoteTask).mockImplementationOnce(() => {
      markStarted();
      return readWait.then(() => cloudRows[0] ?? null);
    });

    const firstSync = synchronizeAccount(userId, signal);
    void firstSync.catch(() => {});
    let finished = false;
    const waiting = waitForAccountSynchronization().then(() => {
      finished = true;
    });
    try {
      await readStarted;

      await Promise.resolve();
      expect(finished).toBe(false);

      await expect(synchronizeAccount(userId, signal)).rejects.toThrow(
        "Synchronization already running"
      );
    } finally {
      releaseRead();
    }

    await firstSync;

    await waiting;
    expect(finished).toBe(true);

    expect(insertRemote).toHaveBeenCalledTimes(2);

    expect(cloudRows.map((row) => row.text)).toEqual(["First", "Second"]);
    const checkpoint = await readSyncCheckpoint(account);
    expect(checkpoint?.value.pending).toBeNull();
    expect(Object.keys(checkpoint?.value.snapshot ?? {})).toHaveLength(2);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("does not send pending work for another account", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage = null;
      onmessageerror = null;
      postMessage() {}
      close() {}
    }
  );

  try {
    const { accountListKey } = await import("../indexedDbStorage");
    const { readSyncCheckpoint, saveSyncCheckpoint } =
      await import("../syncCheckpoint");
    const { initializeWorkspace } = await import("../useListStore");
    const remoteTasks = await import("../remoteTasks");
    const { synchronizeAccountStep } = await import("../cloudSyncCoordinator");

    const alice = accountListKey("alice");
    const bob = accountListKey("bob");

    await saveSyncCheckpoint(alice, null, {
      snapshot: { task: { revision: 1, fingerprint: "saved" } },
      pending: {
        kind: "delete",
        operationId: "operation-1",
        id: "task",
        expectedRevision: 1,
      },
    });
    await initializeWorkspace(bob);

    const readRemote = vi.spyOn(remoteTasks, "readRemoteTask");

    await expect(
      synchronizeAccountStep("alice", new AbortController().signal)
    ).rejects.toThrow("A different workspace is active");

    expect(readRemote).not.toHaveBeenCalled();
    expect((await readSyncCheckpoint(alice))?.value.pending).not.toBeNull();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("automatically synchronizes a new local task", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage = null;
      onmessageerror = null;
      postMessage() {}
      close() {}
    }
  );

  let stopSync = () => {};

  try {
    const { createClient } = await import("@supabase/supabase-js");
    const { accountListKey, readList, saveList } =
      await import("../indexedDbStorage");
    const { readSyncCheckpoint, saveSyncCheckpoint } =
      await import("../syncCheckpoint");
    const { initializeWorkspace, useListStore } =
      await import("../useListStore");
    const { waitForPendingWrites } = await import("../usePersistenceStatus");
    const { startAccountSynchronization } =
      await import("../accountSyncController");
    const remoteTasks = await import("../remoteTasks");
    const supabase = await import("../../utils/supabase");

    const userId = "alice";
    const account = accountListKey(userId);

    await saveList(
      null,
      JSON.stringify({
        state: {
          items: [],
          focusedIndex: 0,
          history: [],
          filters: { search: "", showCompleted: true },
        },
        version: 0,
      }),
      account
    );
    await saveSyncCheckpoint(account, null, { snapshot: {}, pending: null });

    const client = createClient("https://example.test", "test-key", {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    vi.spyOn(supabase, "getSupabaseClient").mockReturnValue(client);

    const cloudRows: Awaited<ReturnType<typeof remoteTasks.readRemoteTasks>> =
      [];

    vi.spyOn(remoteTasks, "readRemoteTasks").mockImplementation(() =>
      Promise.resolve([...cloudRows])
    );
    vi.spyOn(remoteTasks, "readRemoteTask").mockImplementation(
      (_client, _userId, id) =>
        Promise.resolve(cloudRows.find((row) => row.id === id) ?? null)
    );
    const insertRemote = vi
      .spyOn(remoteTasks, "insertRemoteTask")
      .mockImplementation((_client, _userId, payload) => {
        const saved = { ...payload, revision: 1, deleted_at: null };
        cloudRows.push(saved);
        return Promise.resolve(saved);
      });

    await initializeWorkspace(account);

    let state: string = "pending";
    const sync = startAccountSynchronization(userId, (nextState) => {
      state = nextState;
    });
    stopSync = () => sync.stop();

    await vi.waitFor(() => expect(state).toBe("synced"));

    useListStore.getState().addItem("Task from this device");
    expect(await waitForPendingWrites()).toBe("ok");

    await vi.waitFor(() => {
      expect(cloudRows.map((row) => row.text)).toEqual([
        "Task from this device",
      ]);
      expect(state).toBe("synced");
    });

    expect(insertRemote).toHaveBeenCalledOnce();
    expect((await readSyncCheckpoint(account))?.value.pending).toBeNull();
    expect((await readList(account))?.value?.state.items[0].text).toBe(
      "Task from this device"
    );

    sync.stop();
    useListStore.getState().addItem("Local after stop");
    expect(await waitForPendingWrites()).toBe("ok");
    expect(insertRemote).toHaveBeenCalledOnce();
  } finally {
    stopSync();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("refreshes again if a notification arrives during synchronization", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());

  let stopListening: (() => void) | undefined;

  try {
    const { LIST_KEY } = await import("../indexedDbStorage");
    const { initializeWorkspace, useListStore, withInitialSyncReservation } =
      await import("../useListStore");

    await initializeWorkspace(LIST_KEY);

    let reads = 0;
    stopListening = useListStore.persist.onHydrate(() => {
      reads += 1;
      if (reads === 1) window.dispatchEvent(new Event("focus"));
    });

    await expect(
      withInitialSyncReservation(LIST_KEY, async () => {})
    ).resolves.toBeUndefined();

    expect(reads).toBe(2);
  } finally {
    stopListening?.();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});
