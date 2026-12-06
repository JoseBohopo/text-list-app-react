import { expect, it, vi } from "vitest";
import {
  assignGuestTaskIdentities,
  loadGuestTasksWithIdentities,
} from "../guestTaskIdentities";
import type { Item } from "../types/useListStore.types";
import type { PersistedList } from "../validatePersistedState";
import { IDBFactory } from "fake-indexeddb";
import { readList, saveList } from "../indexedDbStorage";

it("assigns identities without changing existing data or undo history", () => {
  const legacy: Item = {
    id: 1,
    text: "Old task",
    selected: false,
    priority: "medium",
    category: "personal",
    completed: false,
    createdAt: "2026-01-01T00:00:00.000Z",
  };

  const list: PersistedList = {
    state: {
      items: [
        legacy,
        { ...legacy, id: 2, text: "Another old task" },
        { ...legacy, id: 3, taskIdentity: "existing-identity" },
      ],
      focusedIndex: 0,
      history: [{ items: [legacy], focusedIndex: 0 }],
      filters: { search: "", showCompleted: true },
    },
    version: 0,
  };

  const original = structuredClone(list);
  const migrated = assignGuestTaskIdentities(list);
  const [first, second, existing] = migrated.state.items;

  expect(typeof first.taskIdentity).toBe("string");
  expect(typeof second.taskIdentity).toBe("string");
  expect(first.taskIdentity).not.toBe(second.taskIdentity);
  expect(existing.taskIdentity).toBe("existing-identity");
  expect(migrated.state.history).toEqual(original.state.history);
  expect(list).toEqual(original);
  expect(assignGuestTaskIdentities(migrated)).toEqual(migrated);
});

it("saves identities once and rejects a stale write", async () => {
  const postMessage = vi.fn();
  const close = vi.fn();

  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      postMessage = postMessage;
      close = close;
    }
  );

  try {
    const legacy: PersistedList = {
      state: {
        items: [
          {
            id: 1,
            text: "Old task",
            selected: false,
            priority: "medium",
            category: "personal",
            completed: false,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        focusedIndex: 0,
        history: [],
        filters: { search: "", showCompleted: true },
      },
      version: 0,
    };

    await saveList(null, JSON.stringify(legacy));

    const [migrated, concurrent] = await Promise.all([
      loadGuestTasksWithIdentities(),
      loadGuestTasksWithIdentities(),
    ]);

    expect(concurrent).toEqual(migrated);
    expect(migrated?.revision).toBe(2);
    expect(typeof migrated?.value?.state.items[0].taskIdentity).toBe("string");
    expect(await readList()).toEqual(migrated);

    expect(await loadGuestTasksWithIdentities()).toEqual(migrated);
    expect(postMessage).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalled();

    expect(await saveList(1, JSON.stringify(legacy))).toEqual({
      status: "conflict",
    });
    expect(await readList()).toEqual(migrated);
  } finally {
    vi.unstubAllGlobals();
  }
});
