import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import * as indexedDbStorage from "../indexedDbStorage";
import { prepareAccountIdentityMigration } from "../accountTaskIdentities";
import type { Item } from "../types/useListStore.types";
import type { PersistedList } from "../validatePersistedState";
import { accountListKey, readList, saveList } from "../indexedDbStorage";
import { migrateAccountIdentities } from "../accountIdentityMigration";
import { saveSyncCheckpoint } from "../syncCheckpoint";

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

function list(items: Item[], historyItems: Item[]): PersistedList {
  return {
    state: {
      items,
      focusedIndex: 0,
      history: [{ items: historyItems, focusedIndex: 0 }],
      filters: { search: "", showCompleted: true },
    },
    version: 0,
  };
}

it("does not merge different legacy tasks with the same ID and date", () => {
  const previous = task(1, "Tarea anterior");
  const current = task(1, "Tarea distinta");
  const original = list([current], [previous]);
  const unchanged = structuredClone(original);

  const migrated = prepareAccountIdentityMigration(original);

  expect(migrated.state.items).toHaveLength(1);

  const { taskIdentity, ...savedTask } = migrated.state.items[0];

  expect(savedTask).toEqual(current);
  expect(taskIdentity).toBeTypeOf("string");
  expect(taskIdentity).not.toBe("");
  expect(migrated.state.history).toEqual([]);
  expect(original).toEqual(unchanged);
});

it("does not trust UUIDs assigned before migration", () => {
  const identity = "11111111-1111-4111-8111-111111111111";
  const previous = { ...task(1, "Original"), taskIdentity: identity };
  const current = { ...task(1, "Editada"), taskIdentity: identity };
  const original = list([current], [previous]);

  const migrated = prepareAccountIdentityMigration(original);

  expect(migrated.state.items).toEqual([current]);
  expect(migrated.state.history).toEqual([]);
});

async function readIdentityBackup(accountKey: string): Promise<unknown> {
  const database = await indexedDbStorage.openListDatabase();

  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(
        indexedDbStorage.LIST_STORE,
        "readonly"
      );
      const request = transaction
        .objectStore(indexedDbStorage.LIST_STORE)
        .get(`identity-migration-backup:${accountKey}`);

      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Backup read aborted"));
    });
  } finally {
    database.close();
  }
}

describe("account identity migration", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", new IDBFactory());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps the original backup and does not migrate twice", async () => {
    const account = accountListKey("alice");
    const original = list(
      [task(1, "Tarea actual")],
      [task(1, "Tarea anterior")]
    );

    await saveList(null, JSON.stringify(original), account);

    expect(await migrateAccountIdentities(account)).toEqual({
      status: "migrated",
      noticePending: true,
    });

    const migrated = await readList(account);
    if (!migrated?.value) throw new Error("Expected migrated list");

    const { taskIdentity, ...current } = migrated.value.state.items[0];

    expect(current).toEqual(original.state.items[0]);
    expect(taskIdentity).toBeTypeOf("string");
    expect(taskIdentity).not.toBe("");
    expect(migrated.value.state.history).toEqual([]);

    const backup = await readIdentityBackup(account);

    expect(backup).toEqual({
      version: 1,
      original: { revision: 1, value: JSON.stringify(original) },
      migratedRevision: 2,
      noticePending: true,
    });

    const edited = {
      ...migrated.value,
      state: {
        ...migrated.value.state,
        items: migrated.value.state.items.map((item) => ({
          ...item,
          text: "Nueva edición",
        })),
        history: [
          {
            items: migrated.value.state.items,
            focusedIndex: migrated.value.state.focusedIndex,
          },
        ],
      },
    };

    await saveList(2, JSON.stringify(edited), account);

    expect(await migrateAccountIdentities(account)).toEqual({
      status: "already-migrated",
      noticePending: true,
    });

    expect(await readList(account)).toEqual({ revision: 3, value: edited });
    expect(await readIdentityBackup(account)).toEqual(backup);
  });

  it.each(["backup", "list"])(
    "rolls back both records when saving the %s fails",
    async (failureTarget) => {
      const account = accountListKey("alice");
      const original = list([task(1, "Actual")], [task(1, "Anterior")]);

      await saveList(null, JSON.stringify(original), account);

      const descriptor = Object.getOwnPropertyDescriptor(
        IDBObjectStore.prototype,
        "put"
      );

      if (!descriptor || typeof descriptor.value !== "function") {
        throw new Error("IndexedDB put method unavailable");
      }

      const originalPut = descriptor.value as IDBObjectStore["put"];
      const failingKey =
        failureTarget === "backup"
          ? `identity-migration-backup:${account}`
          : account;

      const putSpy = vi
        .spyOn(IDBObjectStore.prototype, "put")
        .mockImplementation(function (
          this: IDBObjectStore,
          value: unknown,
          key?: IDBValidKey
        ) {
          if (key === failingKey) throw new Error("Write failed");
          return originalPut.call(this, value, key);
        });

      try {
        await expect(migrateAccountIdentities(account)).rejects.toThrow(
          "Write failed"
        );
      } finally {
        putSpy.mockRestore();
      }

      expect(await readList(account)).toEqual({ revision: 1, value: original });
      expect(await readIdentityBackup(account)).toBeUndefined();
    }
  );

  it("does not migrate an account with an existing checkpoint", async () => {
    const account = accountListKey("alice");
    const original = list([task(1, "Actual")], []);

    await saveList(null, JSON.stringify(original), account);
    await saveSyncCheckpoint(account, null, { snapshot: {}, pending: null });

    await expect(migrateAccountIdentities(account)).rejects.toThrow(
      "Cannot migrate an already synchronized account"
    );

    expect(await readList(account)).toEqual({ revision: 1, value: original });
    expect(await readIdentityBackup(account)).toBeUndefined();
  });

  it("does not change guest tasks or another account", async () => {
    const alice = accountListKey("alice");
    const bob = accountListKey("bob");
    const guest = list([task(1, "Guest")], []);
    const aliceList = list([task(1, "Alice")], []);
    const bobList = list([task(1, "Bob")], []);

    await saveList(null, JSON.stringify(guest));
    await saveList(null, JSON.stringify(aliceList), alice);
    await saveList(null, JSON.stringify(bobList), bob);

    await migrateAccountIdentities(alice);

    expect(await readList()).toEqual({ revision: 1, value: guest });
    expect(await readList(bob)).toEqual({ revision: 1, value: bobList });
    expect(await readIdentityBackup(bob)).toBeUndefined();
  });

  it("preserves a concurrent account update", async () => {
    const account = accountListKey("alice");
    const original = list([task(1, "Original")], []);
    const edited = list([task(1, "Otra pestaña")], []);

    await saveList(null, JSON.stringify(original), account);

    const [migration, save] = await Promise.all([
      migrateAccountIdentities(account),
      saveList(1, JSON.stringify(edited), account),
    ]);

    expect(migration.status).toBe("migrated");

    const latestBeforeMigration = save.status === "saved" ? edited : original;
    const expectedRevision = save.status === "saved" ? 3 : 2;

    const saved = await readList(account);
    expect(saved?.revision).toBe(expectedRevision);
    expect(saved?.value?.state.items[0].text).toBe(
      latestBeforeMigration.state.items[0].text
    );

    expect(await readIdentityBackup(account)).toEqual({
      version: 1,
      original: {
        revision: expectedRevision - 1,
        value: JSON.stringify(latestBeforeMigration),
      },
      migratedRevision: expectedRevision,
      noticePending: true,
    });
  });
});
