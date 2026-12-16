import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountListKey } from "../indexedDbStorage";
import {
  insertRemoteTask,
  readRemoteTask,
  updateRemoteTask,
  type TaskPayload,
} from "../remoteTasks";
import {
  readSyncCheckpoint,
  saveSyncCheckpoint,
  type SyncCheckpoint,
} from "../syncCheckpoint";
import { fingerprintOfPayload } from "../syncPlan";
import { sendPendingCloudCreate } from "../sendPendingCloudCreate";
import { sendPendingCloudUpdate } from "../sendPendingCloudUpdate";

vi.mock("../remoteTasks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../remoteTasks")>();
  return {
    ...actual,
    readRemoteTask: vi.fn(),
    insertRemoteTask: vi.fn(),
    updateRemoteTask: vi.fn(),
  };
});

vi.mock("../../utils/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  return {
    getSupabaseClient: () =>
      createClient("http://localhost:54321", "test-key", {
        auth: { persistSession: false },
      }),
  };
});

const userId = "22222222-2222-4222-8222-222222222222";
const key = accountListKey(userId);

const task: TaskPayload = {
  id: "11111111-1111-4111-8111-111111111111",
  text: "Prueba local",
  priority: "medium",
  category: "personal",
  due_date: null,
  completed: false,
  completed_at: null,
  time_estimate: null,
  created_at: "2026-12-10T09:00:00.000Z",
};

const checkpoint: SyncCheckpoint = {
  snapshot: {},
  pending: { kind: "create", operationId: "operation-1", task },
};

const saved = { ...task, revision: 1, deleted_at: null };

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubGlobal("indexedDB", new IDBFactory());
  await saveSyncCheckpoint(key, null, checkpoint);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("inserts and confirms the pending task", async () => {
  vi.mocked(readRemoteTask).mockResolvedValueOnce(null);
  vi.mocked(insertRemoteTask).mockResolvedValueOnce(saved);

  await sendPendingCloudCreate(userId, new AbortController().signal);

  expect(insertRemoteTask).toHaveBeenCalledOnce();
  expect(await readSyncCheckpoint(key)).toEqual({
    revision: 2,
    value: {
      pending: null,
      snapshot: {
        [task.id]: { revision: 1, fingerprint: fingerprintOfPayload(task) },
      },
    },
  });
});

it("recovers a lost response without inserting twice", async () => {
  vi.mocked(readRemoteTask)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(saved);
  vi.mocked(insertRemoteTask).mockRejectedValueOnce(
    new Error("Connection lost")
  );

  await expect(
    sendPendingCloudCreate(userId, new AbortController().signal)
  ).rejects.toThrow("Connection lost");
  expect((await readSyncCheckpoint(key))?.value.pending).toEqual(
    checkpoint.pending
  );

  await sendPendingCloudCreate(userId, new AbortController().signal);

  expect(insertRemoteTask).toHaveBeenCalledOnce();
  expect((await readSyncCheckpoint(key))?.value.pending).toBeNull();
});

it("does not confirm a different remote task", async () => {
  vi.mocked(readRemoteTask).mockResolvedValueOnce({
    ...saved,
    text: "Different",
  });

  await expect(
    sendPendingCloudCreate(userId, new AbortController().signal)
  ).rejects.toThrow("Saved task differs from pending task");

  expect(insertRemoteTask).not.toHaveBeenCalled();
  expect((await readSyncCheckpoint(key))?.value.pending).toEqual(
    checkpoint.pending
  );
});

it("does not contact the server when cancelled", async () => {
  const controller = new AbortController();
  controller.abort();

  await expect(
    sendPendingCloudCreate(userId, controller.signal)
  ).rejects.toMatchObject({
    name: "AbortError",
  });

  expect(readRemoteTask).not.toHaveBeenCalled();
  expect(insertRemoteTask).not.toHaveBeenCalled();
});

const beforeUpdate = { ...task, text: "Original" };
const remoteBefore = { ...beforeUpdate, revision: 1, deleted_at: null };
const remoteAfter = { ...task, revision: 2, deleted_at: null };

const updateCheckpoint: SyncCheckpoint = {
  snapshot: {
    [task.id]: {
      revision: 1,
      fingerprint: fingerprintOfPayload(beforeUpdate),
    },
  },
  pending: {
    kind: "update",
    operationId: "update-1",
    task,
    expectedRevision: 1,
  },
};

async function seedUpdate() {
  const stored = await readSyncCheckpoint(key);
  if (!stored) throw new Error("Missing test checkpoint");

  expect(
    await saveSyncCheckpoint(key, stored.revision, updateCheckpoint)
  ).toEqual({
    status: "saved",
    revision: 2,
  });
}

it("updates and confirms the pending edit", async () => {
  await seedUpdate();
  vi.mocked(readRemoteTask).mockResolvedValueOnce(remoteBefore);
  vi.mocked(updateRemoteTask).mockResolvedValueOnce({
    status: "updated",
    task: remoteAfter,
  });

  await sendPendingCloudUpdate(userId, new AbortController().signal);

  expect(updateRemoteTask).toHaveBeenCalledOnce();
  expect(await readSyncCheckpoint(key)).toEqual({
    revision: 3,
    value: {
      pending: null,
      snapshot: {
        [task.id]: { revision: 2, fingerprint: fingerprintOfPayload(task) },
      },
    },
  });
});

it("recovers a lost update response without sending it twice", async () => {
  await seedUpdate();
  vi.mocked(readRemoteTask)
    .mockResolvedValueOnce(remoteBefore)
    .mockResolvedValueOnce(remoteAfter);
  vi.mocked(updateRemoteTask).mockRejectedValueOnce(
    new Error("Connection lost")
  );

  await expect(
    sendPendingCloudUpdate(userId, new AbortController().signal)
  ).rejects.toThrow("Connection lost");
  expect((await readSyncCheckpoint(key))?.value.pending).toEqual(
    updateCheckpoint.pending
  );

  await sendPendingCloudUpdate(userId, new AbortController().signal);

  expect(updateRemoteTask).toHaveBeenCalledOnce();
  expect((await readSyncCheckpoint(key))?.value.pending).toBeNull();
});

it("does not confirm a different update from another device", async () => {
  await seedUpdate();
  vi.mocked(readRemoteTask).mockResolvedValueOnce({
    ...remoteAfter,
    text: "Different",
  });

  await expect(
    sendPendingCloudUpdate(userId, new AbortController().signal)
  ).rejects.toThrow("Saved task differs from pending task");

  expect(updateRemoteTask).not.toHaveBeenCalled();
  expect((await readSyncCheckpoint(key))?.value.pending).toEqual(
    updateCheckpoint.pending
  );
});

it("keeps the operation pending if the revision changed during the update", async () => {
  await seedUpdate();
  vi.mocked(readRemoteTask).mockResolvedValueOnce(remoteBefore);
  vi.mocked(updateRemoteTask).mockResolvedValueOnce({ status: "not-updated" });

  await expect(
    sendPendingCloudUpdate(userId, new AbortController().signal)
  ).rejects.toThrow("Remote task changed; reconciliation required");

  expect((await readSyncCheckpoint(key))?.value.pending).toEqual(
    updateCheckpoint.pending
  );
});

const restoreCheckpoint: SyncCheckpoint = {
  snapshot: {
    [task.id]: {
      revision: 1,
      fingerprint: fingerprintOfPayload(beforeUpdate),
      deleted: true,
    },
  },
  pending: {
    kind: "update",
    operationId: "restore-1",
    task,
    expectedRevision: 1,
    restore: true,
  },
};

const deletedRemote = {
  ...remoteBefore,
  deleted_at: "2026-12-10T10:00:00.000Z",
};

async function seedRestore() {
  const stored = await readSyncCheckpoint(key);
  if (!stored) throw new Error("Missing test checkpoint");

  await saveSyncCheckpoint(key, stored.revision, restoreCheckpoint);
}

it("restores and confirms a pending task", async () => {
  await seedRestore();
  vi.mocked(readRemoteTask).mockResolvedValueOnce(deletedRemote);
  vi.mocked(updateRemoteTask).mockResolvedValueOnce({
    status: "updated",
    task: remoteAfter,
  });

  await sendPendingCloudUpdate(userId, new AbortController().signal);

  expect(updateRemoteTask).toHaveBeenCalledWith(
    expect.anything(),
    userId,
    task,
    1,
    "restore"
  );
  expect((await readSyncCheckpoint(key))?.value.pending).toBeNull();
});

it("recovers a lost restoration response without sending twice", async () => {
  await seedRestore();
  vi.mocked(readRemoteTask)
    .mockResolvedValueOnce(deletedRemote)
    .mockResolvedValueOnce(remoteAfter);
  vi.mocked(updateRemoteTask).mockRejectedValueOnce(
    new Error("Connection lost")
  );

  await expect(
    sendPendingCloudUpdate(userId, new AbortController().signal)
  ).rejects.toThrow("Connection lost");

  expect((await readSyncCheckpoint(key))?.value.pending).toEqual(
    restoreCheckpoint.pending
  );

  await sendPendingCloudUpdate(userId, new AbortController().signal);

  expect(updateRemoteTask).toHaveBeenCalledOnce();
  expect((await readSyncCheckpoint(key))?.value.pending).toBeNull();
});

it("does not restore when the cloud task changed", async () => {
  await seedRestore();
  vi.mocked(readRemoteTask).mockResolvedValueOnce({
    ...deletedRemote,
    revision: 3,
  });

  await expect(
    sendPendingCloudUpdate(userId, new AbortController().signal)
  ).rejects.toThrow("Remote task changed; reconciliation required");

  expect(updateRemoteTask).not.toHaveBeenCalled();
  expect((await readSyncCheckpoint(key))?.value.pending).toEqual(
    restoreCheckpoint.pending
  );
});

it("recovers a create cancelled after the remote response", async () => {
  const controller = new AbortController();

  vi.mocked(readRemoteTask)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(saved);
  vi.mocked(insertRemoteTask).mockImplementationOnce(() => {
    controller.abort();
    return Promise.resolve(saved);
  });

  await expect(
    sendPendingCloudCreate(userId, controller.signal)
  ).rejects.toMatchObject({
    name: "AbortError",
  });
  expect((await readSyncCheckpoint(key))?.value.pending).toEqual(
    checkpoint.pending
  );

  await sendPendingCloudCreate(userId, new AbortController().signal);

  expect(insertRemoteTask).toHaveBeenCalledOnce();
  expect((await readSyncCheckpoint(key))?.value.pending).toBeNull();
});

it("recovers an update cancelled after the remote response", async () => {
  await seedUpdate();
  const controller = new AbortController();

  vi.mocked(readRemoteTask)
    .mockResolvedValueOnce(remoteBefore)
    .mockResolvedValueOnce(remoteAfter);
  vi.mocked(updateRemoteTask).mockImplementationOnce(() => {
    controller.abort();
    return Promise.resolve({ status: "updated" as const, task: remoteAfter });
  });

  await expect(
    sendPendingCloudUpdate(userId, controller.signal)
  ).rejects.toMatchObject({
    name: "AbortError",
  });
  expect((await readSyncCheckpoint(key))?.value.pending).toEqual(
    updateCheckpoint.pending
  );

  await sendPendingCloudUpdate(userId, new AbortController().signal);

  expect(updateRemoteTask).toHaveBeenCalledOnce();
  expect((await readSyncCheckpoint(key))?.value.pending).toBeNull();
});
