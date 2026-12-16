import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountListKey } from "../indexedDbStorage";
import { prepareCloudOperation } from "../prepareCloudOperation";
import { toRemoteTask } from "../remoteTasks";
import { readSyncCheckpoint, saveSyncCheckpoint } from "../syncCheckpoint";
import { fingerprintOf, type SyncSnapshot } from "../syncPlan";
import type { Item } from "../types/useListStore.types";

vi.mock("../useListStore", () => ({
  hasUnsettledWorkspace: () => false,
  useListStore: { getState: () => ({ items: [edited] }) },
}));

const key = accountListKey("22222222-2222-4222-8222-222222222222");

const original: Item = {
  id: 1,
  taskIdentity: "11111111-1111-4111-8111-111111111111",
  text: "Original",
  selected: false,
  priority: "medium",
  category: "personal",
  completed: false,
  createdAt: "2026-12-10T09:00:00.000Z",
};

const edited: Item = { ...original, text: "Editada" };

function snapshot(deleted = false): SyncSnapshot {
  return {
    "11111111-1111-4111-8111-111111111111": {
      revision: 3,
      fingerprint: fingerprintOf(original),
      ...(deleted ? { deleted: true as const } : {}),
    },
  };
}

async function seedSnapshot(value: SyncSnapshot) {
  await saveSyncCheckpoint(key, null, { snapshot: value, pending: null });
  const stored = await readSyncCheckpoint(key);
  if (!stored) throw new Error("Missing test checkpoint");
  return stored;
}

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("prepares an edited task with its previous revision", async () => {
  const stored = await seedSnapshot(snapshot());

  await prepareCloudOperation(key, stored, "ok", "update");

  const result = await readSyncCheckpoint(key);
  expect(result).toMatchObject({
    revision: 2,
    value: {
      snapshot: snapshot(),
      pending: {
        kind: "update",
        task: toRemoteTask(edited),
        expectedRevision: 3,
      },
    },
  });
  expect(result?.value.pending?.operationId).toBeTruthy();
});

it("still prepares a new task", async () => {
  const stored = await seedSnapshot({});

  await prepareCloudOperation(key, stored, "ok", "create");

  expect((await readSyncCheckpoint(key))?.value.pending).toMatchObject({
    kind: "create",
    task: toRemoteTask(edited),
  });
});

it("prepares a deleted cloud task for restoration", async () => {
  const stored = await seedSnapshot(snapshot(true));

  await prepareCloudOperation(key, stored, "ok", "update");

  const result = await readSyncCheckpoint(key);

  expect(result?.value.pending).toMatchObject({
    kind: "update",
    task: toRemoteTask(edited),
    expectedRevision: 3,
    restore: true,
  });
  expect(result?.value.pending?.operationId).toBeTruthy();
});

it("does not overwrite a newer checkpoint", async () => {
  const stored = await seedSnapshot(snapshot());
  await saveSyncCheckpoint(key, stored.revision, stored.value);

  await expect(
    prepareCloudOperation(key, stored, "ok", "update")
  ).rejects.toThrow("Checkpoint changed in another tab");

  expect((await readSyncCheckpoint(key))?.value.pending).toBeNull();
});

it("prepares a locally deleted task for cloud deletion", async () => {
  const deletedId = "22222222-2222-4222-8222-222222222222";
  const deleted = { ...original, taskIdentity: deletedId };

  const stored = await seedSnapshot({
    [deletedId]: {
      revision: 3,
      fingerprint: fingerprintOf(deleted),
    },
  });

  await prepareCloudOperation(key, stored, "ok", "delete");

  const pending = (await readSyncCheckpoint(key))?.value.pending;

  expect(pending).toMatchObject({
    kind: "delete",
    id: deletedId,
    expectedRevision: 3,
  });
  expect(pending?.operationId).toBeTruthy();
});

it("does not prepare a deletion when no task was deleted", async () => {
  const stored = await seedSnapshot(snapshot());

  await expect(
    prepareCloudOperation(key, stored, "ok", "delete")
  ).rejects.toThrow("Expected at least one deleted local task");

  expect((await readSyncCheckpoint(key))?.value.pending).toBeNull();
});
