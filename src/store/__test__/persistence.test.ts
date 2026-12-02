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
