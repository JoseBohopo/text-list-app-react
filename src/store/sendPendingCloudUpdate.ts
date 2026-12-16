import { accountListKey } from "./indexedDbStorage";
import { readRemoteTask, updateRemoteTask } from "./remoteTasks";
import {
  confirmPendingTask,
  readSyncCheckpoint,
  saveSyncCheckpoint,
} from "./syncCheckpoint";
import { assertCloudTaskUnchanged } from "./syncPlan";
import { getSupabaseClient } from "../utils/supabase";

export async function sendPendingCloudUpdate(
  userId: string,
  signal: AbortSignal
): Promise<void> {
  const key = accountListKey(userId);
  const stored = await readSyncCheckpoint(key);
  const pending = stored?.value.pending;

  if (!stored || pending?.kind !== "update") {
    throw new Error("No pending update operation");
  }

  const previous = Object.hasOwn(stored.value.snapshot, pending.task.id)
    ? stored.value.snapshot[pending.task.id]
    : undefined;

  if (previous?.revision !== pending.expectedRevision) {
    throw new Error("Unexpected checkpoint snapshot");
  }

  const isRestoration = pending.restore === true;
  const checkpointIsDeleted = previous.deleted === true;

  if (checkpointIsDeleted !== isRestoration) {
    throw new Error("Unexpected checkpoint snapshot");
  }

  signal.throwIfAborted();

  const client = getSupabaseClient();
  const cloudTask = await readRemoteTask(client, userId, pending.task.id);

  signal.throwIfAborted();

  if (cloudTask?.id !== pending.task.id) {
    throw new Error("Remote task not found");
  }

  let savedTask = cloudTask;
  const responseMayHaveBeenLost =
    cloudTask.revision === pending.expectedRevision + 1;

  if (!responseMayHaveBeenLost) {
    assertCloudTaskUnchanged(cloudTask, previous);

    const operation = isRestoration ? "restore" : "update";
    const result = await updateRemoteTask(
      client,
      userId,
      pending.task,
      pending.expectedRevision,
      operation
    );

    if (result.status !== "updated") {
      throw new Error("Remote task changed; reconciliation required");
    }

    savedTask = result.task;
  }

  signal.throwIfAborted();

  const confirmed = confirmPendingTask(
    stored.value,
    pending.operationId,
    savedTask
  );

  const result = await saveSyncCheckpoint(key, stored.revision, confirmed);

  if (result.status === "conflict") {
    throw new Error("Checkpoint changed before confirmation");
  }
}
