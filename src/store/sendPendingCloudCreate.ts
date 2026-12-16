import { accountListKey } from "./indexedDbStorage";
import { insertRemoteTask, readRemoteTask } from "./remoteTasks";
import {
  confirmPendingTask,
  readSyncCheckpoint,
  saveSyncCheckpoint,
} from "./syncCheckpoint";
import { getSupabaseClient } from "../utils/supabase";

export async function sendPendingCloudCreate(
  userId: string,
  signal: AbortSignal
): Promise<void> {
  const key = accountListKey(userId);
  const stored = await readSyncCheckpoint(key);
  const pending = stored?.value.pending;

  if (!stored || pending?.kind !== "create") {
    throw new Error("No pending create operation");
  }

  signal.throwIfAborted();

  const client = getSupabaseClient();
  const existing = await readRemoteTask(client, userId, pending.task.id);

  signal.throwIfAborted();

  const saved =
    existing ?? (await insertRemoteTask(client, userId, pending.task));

  signal.throwIfAborted();

  const confirmed = confirmPendingTask(
    stored.value,
    pending.operationId,
    saved
  );
  const result = await saveSyncCheckpoint(key, stored.revision, confirmed);

  if (result.status === "conflict") {
    throw new Error("Checkpoint changed before confirmation");
  }
}
