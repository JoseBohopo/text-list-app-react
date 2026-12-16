import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountListKey } from "../indexedDbStorage";
import {
  deleteRemoteTask,
  readRemoteTask,
  type TaskPayload,
} from "../remoteTasks";
import {
  readSyncCheckpoint,
  saveSyncCheckpoint,
  type SyncCheckpoint,
} from "../syncCheckpoint";
import { fingerprintOfPayload } from "../syncPlan";
import { sendPendingCloudDelete } from "../sendPendingCloudDelete";

vi.mock("../remoteTasks", async (importOriginal) => {
  const original = await importOriginal<typeof import("../remoteTasks")>();

  return {
    ...original,
    readRemoteTask: vi.fn(),
    deleteRemoteTask: vi.fn(),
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
  text: "Task",
  priority: "medium",
  category: "personal",
  due_date: null,
  completed: false,
  completed_at: null,
  time_estimate: null,
  created_at: "2026-12-10T09:00:00.000Z",
};

const checkpoint: SyncCheckpoint = {
  snapshot: {
    [task.id]: {
      revision: 3,
      fingerprint: fingerprintOfPayload(task),
    },
  },
  pending: {
    kind: "delete",
    operationId: "delete-1",
    id: task.id,
    expectedRevision: 3,
  },
};

const activeTask = { ...task, revision: 3, deleted_at: null };
const deletedTask = {
  ...task,
  revision: 4,
  deleted_at: "2026-12-10T10:00:00.000Z",
};

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubGlobal("indexedDB", new IDBFactory());
  await saveSyncCheckpoint(key, null, checkpoint);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("deletes and confirms the pending task", async () => {
  vi.mocked(readRemoteTask).mockResolvedValueOnce(activeTask);
  vi.mocked(deleteRemoteTask).mockResolvedValueOnce({
    status: "deleted",
    task: deletedTask,
  });

  await sendPendingCloudDelete(userId, new AbortController().signal);

  expect(deleteRemoteTask).toHaveBeenCalledWith(
    expect.anything(),
    userId,
    task.id,
    3
  );
  expect((await readSyncCheckpoint(key))?.value).toEqual({
    pending: null,
    snapshot: {
      [task.id]: {
        revision: 4,
        fingerprint: fingerprintOfPayload(task),
        deleted: true,
      },
    },
  });
});

it("recovers a lost response without deleting twice", async () => {
  vi.mocked(readRemoteTask)
    .mockResolvedValueOnce(activeTask)
    .mockResolvedValueOnce(deletedTask);
  vi.mocked(deleteRemoteTask).mockRejectedValueOnce(
    new Error("Connection lost")
  );

  await expect(
    sendPendingCloudDelete(userId, new AbortController().signal)
  ).rejects.toThrow("Connection lost");

  expect((await readSyncCheckpoint(key))?.value.pending).toEqual(
    checkpoint.pending
  );

  await sendPendingCloudDelete(userId, new AbortController().signal);

  expect(deleteRemoteTask).toHaveBeenCalledOnce();
  expect((await readSyncCheckpoint(key))?.value.pending).toBeNull();
});

it("keeps the operation pending when the cloud task changed", async () => {
  vi.mocked(readRemoteTask).mockResolvedValueOnce({
    ...activeTask,
    revision: 5,
  });

  await expect(
    sendPendingCloudDelete(userId, new AbortController().signal)
  ).rejects.toThrow("Remote task changed; reconciliation required");

  expect(deleteRemoteTask).not.toHaveBeenCalled();
  expect((await readSyncCheckpoint(key))?.value.pending).toEqual(
    checkpoint.pending
  );
});

it("does not confirm when the delete loses a race", async () => {
  vi.mocked(readRemoteTask).mockResolvedValueOnce(activeTask);
  vi.mocked(deleteRemoteTask).mockResolvedValueOnce({
    status: "not-deleted",
  });

  await expect(
    sendPendingCloudDelete(userId, new AbortController().signal)
  ).rejects.toThrow("Remote task changed; reconciliation required");

  expect((await readSyncCheckpoint(key))?.value.pending).toEqual(
    checkpoint.pending
  );
});

it("recovers a delete cancelled after the remote response", async () => {
  const controller = new AbortController();

  vi.mocked(readRemoteTask)
    .mockResolvedValueOnce(activeTask)
    .mockResolvedValueOnce(deletedTask);
  vi.mocked(deleteRemoteTask).mockImplementationOnce(() => {
    controller.abort();
    return Promise.resolve({ status: "deleted" as const, task: deletedTask });
  });

  await expect(
    sendPendingCloudDelete(userId, controller.signal)
  ).rejects.toMatchObject({
    name: "AbortError",
  });
  expect((await readSyncCheckpoint(key))?.value.pending).toEqual(
    checkpoint.pending
  );

  await sendPendingCloudDelete(userId, new AbortController().signal);

  expect(deleteRemoteTask).toHaveBeenCalledOnce();
  expect((await readSyncCheckpoint(key))?.value.pending).toBeNull();
});

it("preserves an edit made after reconciliation commits", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());

  let onNotify = () => {};

  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage = null;
      onmessageerror = null;
      postMessage() {
        onNotify();
      }
      close() {}
    }
  );

  try {
    const { createClient } = await import("@supabase/supabase-js");
    const { accountListKey, readList, saveList } =
      await import("../indexedDbStorage");
    const { saveSyncCheckpoint } = await import("../syncCheckpoint");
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

    const remoteItem = {
      id: 1,
      taskIdentity: "11111111-1111-4111-8111-111111111111",
      text: "Remote task",
      selected: false,
      priority: "medium" as const,
      category: "personal" as const,
      completed: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    vi.spyOn(remoteTasks, "readRemoteTasks").mockResolvedValue([
      {
        ...remoteTasks.toRemoteTask(remoteItem),
        revision: 1,
        deleted_at: null,
      },
    ]);

    onNotify = () => {
      onNotify = () => {};
      useListStore.getState().addItem("Concurrent edit");
    };

    await expect(
      reconcileAccountTasks(userId, new AbortController().signal)
    ).rejects.toThrow();

    expect(await waitForPendingWrites()).toBe("conflict");
    expect(useListStore.getState().items.map((item) => item.text)).toContain(
      "Concurrent edit"
    );
    expect((await readList(account))?.value?.state.items[0].text).toBe(
      "Remote task"
    );
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});
