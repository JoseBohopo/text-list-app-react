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
