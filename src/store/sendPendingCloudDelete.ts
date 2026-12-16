import { accountListKey } from "./indexedDbStorage";
import {
  deleteRemoteTask,
  readRemoteTask,
  type RemoteTaskRow,
} from "./remoteTasks";
import {
  confirmPendingTask,
  readSyncCheckpoint,
  saveSyncCheckpoint,
} from "./syncCheckpoint";
import { assertCloudTaskUnchanged, type SyncedTask } from "./syncPlan";
import { getSupabaseClient } from "../utils/supabase";

export async function sendPendingCloudDelete(
  userId: string,
  signal: AbortSignal
): Promise<void> {
  const key = accountListKey(userId);
  const stored = await readSyncCheckpoint(key);
  const pending = stored?.value.pending;

  if (!stored || pending?.kind !== "delete") {
    throw new Error("No pending delete operation");
  }

  const previous = Object.hasOwn(stored.value.snapshot, pending.id)
    ? stored.value.snapshot[pending.id]
    : undefined;

  if (!previous || previous.deleted) {
    throw new Error("Unexpected checkpoint snapshot");
  }

  if (previous.revision !== pending.expectedRevision) {
    throw new Error("Unexpected checkpoint snapshot");
  }

  const cloudResult = await deleteTaskOrReadPreviousResult(
    userId,
    pending.id,
    previous,
    signal
  );

  signal.throwIfAborted();

  const confirmed = confirmPendingTask(
    stored.value,
    pending.operationId,
    cloudResult
  );

  const result = await saveSyncCheckpoint(key, stored.revision, confirmed);

  if (result.status === "conflict") {
    throw new Error("Checkpoint changed before confirmation");
  }
}

async function deleteTaskOrReadPreviousResult(
  userId: string,
  taskId: string,
  previous: SyncedTask,
  signal: AbortSignal
): Promise<RemoteTaskRow> {
  signal.throwIfAborted();

  const client = getSupabaseClient();
  const cloudTask = await readRemoteTask(client, userId, taskId);

  signal.throwIfAborted();

  if (cloudTask?.id !== taskId) {
    throw new Error("Remote task not found");
  }

  // A previous attempt may have succeeded; the caller verifies the result.
  if (cloudTask.revision === previous.revision + 1) {
    return cloudTask;
  }

  assertCloudTaskUnchanged(cloudTask, previous);

  const result = await deleteRemoteTask(
    client,
    userId,
    taskId,
    previous.revision
  );

  if (result.status !== "deleted") {
    throw new Error("Remote task changed; reconciliation required");
  }

  return result.task;
}
