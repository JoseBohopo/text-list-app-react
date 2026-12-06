import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { readList, saveList } from "../indexedDbStorage";
import { useListStore } from "../useListStore";
import { usePersistenceStatus } from "../usePersistenceStatus";

async function restoreSavedListAfterReset() {
  await vi.waitFor(() => {
    expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
    expect(usePersistenceStatus.getState().status).toBe("ok");
  });

  const saved = await readList();
  if (!saved?.value) throw new Error("Store was not saved");

  useListStore.getState().reset();

  await vi.waitFor(() => {
    expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
    expect(usePersistenceStatus.getState().status).toBe("ok");
  });

  const cleared = await readList();
  if (!cleared) throw new Error("Store was not reset");

  expect(await saveList(cleared.revision, JSON.stringify(saved.value))).toEqual(
    {
      status: "saved",
      revision: cleared.revision + 1,
    }
  );

  await useListStore.persist.rehydrate();
  expect(usePersistenceStatus.getState().status).toBe("ok");
}
beforeAll(async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  await useListStore.persist.rehydrate();
  expect(usePersistenceStatus.getState().status).toBe("ok");
});

beforeEach(async () => {
  useListStore.getState().reset();

  await vi.waitFor(() => {
    expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
    expect(usePersistenceStatus.getState().status).toBe("ok");
  });
});

afterEach(async () => {
  await vi.waitFor(() => {
    expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

it("keeps timestamps as strings after rehydration and undo", async () => {
  useListStore.getState().addItem("task");
  const { id } = useListStore.getState().items[0];
  useListStore.getState().completedItem(id);

  const { createdAt, completedAt } = useListStore.getState().items[0];
  expect(typeof createdAt).toBe("string");
  expect(typeof completedAt).toBe("string");

  await vi.waitFor(() => {
    expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
    expect(usePersistenceStatus.getState().status).toBe("ok");
  });

  const saved = await readList();
  if (!saved?.value) throw new Error("Store was not saved");

  useListStore.getState().reset();

  await vi.waitFor(() => {
    expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
    expect(usePersistenceStatus.getState().status).toBe("ok");
  });

  const cleared = await readList();
  if (!cleared) throw new Error("Store was not reset");

  expect(await saveList(cleared.revision, JSON.stringify(saved.value))).toEqual(
    {
      status: "saved",
      revision: cleared.revision + 1,
    }
  );

  await useListStore.persist.rehydrate();

  expect(useListStore.getState().items[0]).toMatchObject({
    createdAt,
    completedAt,
    completed: true,
  });

  expect(useListStore.getState().undo()).toBe(true);
  expect(useListStore.getState().items[0]).toMatchObject({
    createdAt,
    completed: false,
  });
  expect(useListStore.getState().items[0].completedAt).toBeUndefined();
});

describe("addItem", () => {
  it("adds an item to the list", () => {
    useListStore.getState().addItem("hello");
    expect(useListStore.getState().items).toHaveLength(1);
    expect(useListStore.getState().items[0].text).toBe("hello");
  });

  it("avoids duplicate ids after restoring saved items", () => {
    useListStore.getState().addItem("saved");
    const savedItems = useListStore.getState().items;

    useListStore.getState().reset();
    useListStore.setState({ items: savedItems });
    useListStore.getState().addItem("new");

    const ids = useListStore.getState().items.map((item) => item.id);
    expect(new Set(ids).size).toBe(2);
  });
});

describe("toggleItem", () => {
  it("toggles selected state", () => {
    useListStore.getState().addItem("hello");
    const { id } = useListStore.getState().items[0];
    useListStore.getState().toggleItem(id);
    expect(useListStore.getState().items[0].selected).toBe(true);
    useListStore.getState().toggleItem(id);
    expect(useListStore.getState().items[0].selected).toBe(false);
  });
});

describe("updateItem", () => {
  it("updates a task and restores it with undo", () => {
    useListStore.getState().addItem("Original", "low", "work", "2026-12-01");
    const original = useListStore.getState().items[0];

    useListStore.getState().updateItem(original.id, {
      text: "Updated",
      priority: "high",
      category: "personal",
      dueDate: undefined,
    });

    expect(useListStore.getState().items[0]).toEqual({
      ...original,
      text: "Updated",
      priority: "high",
      category: "personal",
      dueDate: undefined,
    });

    expect(useListStore.getState().undo()).toBe(true);
    expect(useListStore.getState().items[0]).toEqual(original);
  });
});

describe("updateItemIfUnchanged", () => {
  it("updates an unchanged task and preserves unrelated changes", () => {
    useListStore.getState().addItem("First");
    useListStore.getState().addItem("Second");

    const [first, second] = useListStore.getState().items;
    useListStore.getState().updateItem(second.id, { text: "Other change" });

    expect(
      useListStore.getState().updateItemIfUnchanged(first, { text: "My edit" })
    ).toBe(true);

    expect(useListStore.getState().items.map((item) => item.text)).toEqual([
      "My edit",
      "Other change",
    ]);

    expect(useListStore.getState().undo()).toBe(true);
    expect(useListStore.getState().items.map((item) => item.text)).toEqual([
      "First",
      "Other change",
    ]);
  });

  it.each(["changed", "completed", "removed"] as const)(
    "rejects an edit when the original task was %s",
    (change) => {
      useListStore.getState().addItem("Original");
      const original = useListStore.getState().items[0];

      if (change === "changed") {
        useListStore.getState().updateItem(original.id, { text: "Newer" });
      } else if (change === "completed") {
        useListStore.getState().completedItem(original.id);
      } else {
        useListStore.getState().removeItem(original.id);
      }

      const { items, history } = useListStore.getState();

      expect(
        useListStore.getState().updateItemIfUnchanged(original, {
          text: "My edit",
        })
      ).toBe(false);

      expect(useListStore.getState().items).toEqual(items);
      expect(useListStore.getState().history).toBe(history);
    }
  );
});

describe("removeSelected", () => {
  it("removes selected items and resets focusedIndex", () => {
    useListStore.getState().addItem("a");
    useListStore.getState().addItem("b");
    const { id } = useListStore.getState().items[0];
    useListStore.getState().toggleItem(id);
    useListStore.getState().removeSelected();
    expect(useListStore.getState().items).toHaveLength(1);
    expect(useListStore.getState().focusedIndex).toBe(0);
  });
});

describe("removeItem", () => {
  it("removes only the specified item and restores it with undo", () => {
    const store = useListStore.getState();
    store.addItem("a");
    store.addItem("b");
    store.addItem("c");

    const targetId = useListStore.getState().items[1].id;
    useListStore.getState().setFocusIndex(2);

    useListStore.getState().removeItem(targetId);

    expect(useListStore.getState().items.map((item) => item.text)).toEqual([
      "a",
      "c",
    ]);
    expect(useListStore.getState().focusedIndex).toBe(1);

    expect(useListStore.getState().undo()).toBe(true);
    expect(useListStore.getState().items.map((item) => item.text)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(useListStore.getState().focusedIndex).toBe(2);
  });

  it("does nothing when the item does not exist", () => {
    useListStore.getState().addItem("a");

    const before = useListStore.getState();
    const historyLength = before.history.length;

    useListStore.getState().removeItem(-1);

    expect(useListStore.getState().items).toEqual(before.items);
    expect(useListStore.getState().history).toHaveLength(historyLength);
  });
});

describe("combineItems", () => {
  it("restores both tasks separately with one undo", () => {
    useListStore
      .getState()
      .addItem("Buy eggs", "high", "shopping", "2026-12-01");

    const original = useListStore.getState().items[0];

    useListStore.getState().combineItems(
      original.id,
      {
        text: "Buy bread",
        priority: "low",
        category: "shopping",
        dueDate: "2026-12-05",
      },
      {
        text: "Buy bread and eggs",
        priority: "high",
        category: "shopping",
        dueDate: "2026-12-03",
      },
      original
    );

    expect(useListStore.getState().items).toHaveLength(1);
    expect(useListStore.getState().items[0]).toMatchObject({
      text: "Buy bread and eggs",
      dueDate: "2026-12-03",
    });

    const combinedIdentity = useListStore.getState().items[0].taskIdentity;
    expect(typeof combinedIdentity).toBe("string");
    expect(combinedIdentity).not.toBe(original.taskIdentity);

    expect(useListStore.getState().undo()).toBe(true);

    const restored = useListStore.getState().items;
    expect(typeof restored[1].taskIdentity).toBe("string");
    expect(restored[1].taskIdentity).not.toBe(original.taskIdentity);
    expect(restored[1].taskIdentity).not.toBe(combinedIdentity);
    expect(restored).toHaveLength(2);
    expect(restored[0]).toEqual(original);
    expect(restored[1]).toMatchObject({
      text: "Buy bread",
      priority: "low",
      category: "shopping",
      dueDate: "2026-12-05",
      completed: false,
      selected: false,
    });
    expect(restored[1].id).not.toBe(original.id);
  });

  it("does not combine a completed task", () => {
    useListStore.getState().addItem("Buy eggs");
    const id = useListStore.getState().items[0].id;

    useListStore.getState().completedItem(id);

    const before = useListStore.getState().items;
    const historyLength = useListStore.getState().history.length;

    const original = useListStore.getState().items[0];

    const applied = useListStore.getState().combineItems(
      id,
      { text: "Buy bread", priority: "medium", category: "shopping" },
      {
        text: "Buy bread and eggs",
        priority: "medium",
        category: "shopping",
        dueDate: "2026-12-05",
      },
      original
    );

    expect(applied).toBe(false);
    expect(useListStore.getState().items).toEqual(before);
    expect(useListStore.getState().history).toHaveLength(historyLength);
  });

  it("restores both tasks after rehydration and undo", async () => {
    useListStore.getState().addItem("Buy eggs");
    const original = useListStore.getState().items[0];

    useListStore.getState().combineItems(
      original.id,
      { text: "Buy bread", priority: "low", category: "shopping" },
      {
        text: "Buy bread and eggs",
        priority: "high",
        category: "shopping",
        dueDate: "2026-12-03",
      },
      original
    );

    await restoreSavedListAfterReset();

    expect(useListStore.getState().undo()).toBe(true);
    expect(useListStore.getState().items.map((item) => item.text)).toEqual([
      "Buy eggs",
      "Buy bread",
    ]);
  });

  it("uses the chosen priority and category", () => {
    useListStore.getState().addItem("Buy eggs", "high", "work");
    const original = useListStore.getState().items[0];

    useListStore.getState().combineItems(
      original.id,
      { text: "Buy bread", priority: "low", category: "shopping" },
      {
        text: "Buy bread and eggs",
        priority: "low",
        category: "work",
      },
      original
    );

    expect(useListStore.getState().items[0]).toMatchObject({
      text: "Buy bread and eggs",
      priority: "low",
      category: "work",
    });
  });

  it("does not combine if the existing task changed during review", () => {
    useListStore.getState().addItem("Buy eggs", "high", "shopping");
    const original = useListStore.getState().items[0];

    useListStore.getState().updateItem(original.id, {
      text: "Buy organic eggs",
    });

    const before = useListStore.getState();

    const applied = useListStore
      .getState()
      .combineItems(
        original.id,
        { text: "Buy bread", priority: "low", category: "shopping" },
        { text: "Buy bread and eggs", priority: "high", category: "shopping" },
        original
      );

    expect(applied).toBe(false);
    expect(useListStore.getState().items).toEqual(before.items);
    expect(useListStore.getState().history).toHaveLength(before.history.length);
  });
});

describe("removeSelected — focusedIndex", () => {
  it("sets focusedIndex to -1 when list is empty after removal", () => {
    useListStore.getState().addItem("a");
    const { id } = useListStore.getState().items[0];
    useListStore.getState().toggleItem(id);
    useListStore.getState().removeSelected();
    expect(useListStore.getState().focusedIndex).toBe(-1);
  });

  it("sets focusedIndex to last index when current index is out of bounds", () => {
    useListStore.getState().addItem("a");
    useListStore.getState().addItem("b");
    useListStore.getState().addItem("c");
    useListStore.setState({ ...useListStore.getState(), focusedIndex: 2 });
    const { id } = useListStore.getState().items[2];
    useListStore.getState().toggleItem(id);
    useListStore.getState().removeSelected();
    expect(useListStore.getState().focusedIndex).toBe(1);
  });

  it("keeps focusedIndex when it is still within bounds", () => {
    useListStore.getState().addItem("a");
    useListStore.getState().addItem("b");
    useListStore.getState().addItem("c");
    useListStore.setState({ ...useListStore.getState(), focusedIndex: 0 });
    const { id } = useListStore.getState().items[2];
    useListStore.getState().toggleItem(id);
    useListStore.getState().removeSelected();
    expect(useListStore.getState().focusedIndex).toBe(0);
  });
});

describe("setFocusIndex", () => {
  it("updates focusedIndex within bounds", () => {
    useListStore.getState().addItem("a");
    useListStore.getState().addItem("b");
    useListStore.getState().setFocusIndex(1);
    expect(useListStore.getState().focusedIndex).toBe(1);
  });

  it("ignores out of bounds index", () => {
    useListStore.getState().addItem("a");
    useListStore.getState().setFocusIndex(99);
    expect(useListStore.getState().focusedIndex).toBe(0);
  });
});

describe("undo", () => {
  it("returns false when history is empty", () => {
    expect(useListStore.getState().undo()).toBe(false);
  });

  it("restores previous snapshot", () => {
    useListStore.getState().addItem("a");
    useListStore.getState().addItem("b");
    useListStore.getState().undo();
    expect(useListStore.getState().items).toHaveLength(1);
  });

  it("keeps only the 20 most recent undo actions", () => {
    for (let i = 1; i <= 25; i++) {
      useListStore.getState().addItem(`Task ${i}`);
    }

    expect(useListStore.getState().history).toHaveLength(20);

    for (let i = 0; i < 20; i++) {
      expect(useListStore.getState().undo()).toBe(true);
    }

    expect(useListStore.getState().items.map((item) => item.text)).toEqual([
      "Task 1",
      "Task 2",
      "Task 3",
      "Task 4",
      "Task 5",
    ]);
    expect(useListStore.getState().undo()).toBe(false);
  });

  it("keeps tasks and the newest history when rehydrating older data", async () => {
    useListStore.getState().addItem("saved");
    const { items, filters } = useListStore.getState();
    const item = items[0];

    const history = Array.from({ length: 25 }, (_, i) => ({
      items: [{ ...item, text: `Snapshot ${i + 1}` }],
      focusedIndex: 0,
    }));

    await vi.waitFor(() => {
      expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
      expect(usePersistenceStatus.getState().status).toBe("ok");
    });

    const current = await readList();
    if (!current) throw new Error("Store was not saved");

    expect(
      await saveList(
        current.revision,
        JSON.stringify({
          state: { items, filters, focusedIndex: 0, history },
          version: 0,
        })
      )
    ).toEqual({ status: "saved", revision: current.revision + 1 });

    await useListStore.persist.rehydrate();

    const restored = useListStore.getState();
    expect(restored.items[0].text).toBe("saved");
    expect(restored.history).toHaveLength(20);
    expect(restored.history[0].items[0].text).toBe("Snapshot 6");
    expect(restored.history[19].items[0].text).toBe("Snapshot 25");
  });

  it("keeps changes in memory when saving fails and saves them on recovery", async () => {
    const savedBefore = await readList();

    const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });

    try {
      useListStore.getState().addItem("First task");

      await vi.waitFor(() => {
        expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
        expect(usePersistenceStatus.getState().status).toBe("write-error");
      });

      expect(useListStore.getState().items[0].text).toBe("First task");
      expect(open).toHaveBeenCalledOnce();
      open.mockRestore();

      expect(await readList()).toEqual(savedBefore);

      useListStore.getState().addItem("Second task");

      await vi.waitFor(() => {
        expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
        expect(usePersistenceStatus.getState().status).toBe("ok");
      });

      expect(await readList()).toMatchObject({
        value: {
          state: {
            items: [{ text: "First task" }, { text: "Second task" }],
            history: [{ items: [] }, { items: [{ text: "First task" }] }],
          },
        },
      });
    } finally {
      open.mockRestore();
    }
  });
});

it("keeps unique task identities through editing, reload and undo", async () => {
  useListStore.getState().addItem("First");
  useListStore.getState().addItem("Second");

  const [first, second] = useListStore.getState().items;
  const firstIdentity: unknown = Reflect.get(first, "taskIdentity");
  const secondIdentity: unknown = Reflect.get(second, "taskIdentity");

  expect(typeof firstIdentity).toBe("string");
  expect(firstIdentity).not.toBe("");
  expect(secondIdentity).not.toBe(firstIdentity);

  useListStore.getState().updateItem(first.id, { text: "Updated" });

  await restoreSavedListAfterReset();

  expect(Reflect.get(useListStore.getState().items[0], "taskIdentity")).toBe(
    firstIdentity
  );

  expect(useListStore.getState().undo()).toBe(true);
  expect(Reflect.get(useListStore.getState().items[0], "taskIdentity")).toBe(
    firstIdentity
  );
});
