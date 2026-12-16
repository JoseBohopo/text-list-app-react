import { accountListKey, readList } from "./indexedDbStorage";
import { readRemoteTasks } from "./remoteTasks";
import { readSyncCheckpoint, saveReconciledSyncState } from "./syncCheckpoint";
import { getSupabaseClient } from "../utils/supabase";
import {
  hasUnsettledWorkspace,
  isActiveWorkspace,
  useListStore,
  withInitialSyncReservation,
} from "./useListStore";
import { openListSync } from "./listSync";
import { planSync, reconcileCloudTasks, type SyncPlan } from "./syncPlan";
import { sendPendingCloudCreate } from "./sendPendingCloudCreate";
import { sendPendingCloudUpdate } from "./sendPendingCloudUpdate";
import { sendPendingCloudDelete } from "./sendPendingCloudDelete";
import { waitForPendingWrites } from "./usePersistenceStatus";
import { prepareCloudOperation } from "./prepareCloudOperation";

export class CloudSyncConflictError extends Error {
  constructor() {
    super("Remote and local task changes conflict");
  }
}

export async function reconcileAccountTasks(
  userId: string,
  signal: AbortSignal
): Promise<void> {
  const key = accountListKey(userId);

  if (hasUnsettledWorkspace()) {
    throw new Error("Local workspace is not settled");
  }

  await withInitialSyncReservation(key, async () => {
    signal.throwIfAborted();

    const checkpoint = await readSyncCheckpoint(key);
    if (!checkpoint) throw new Error("Initial checkpoint is missing");
    if (checkpoint.value.pending) {
      throw new Error("A pending operation must be resolved first");
    }

    const local = await readList(key);
    if (!local?.value) throw new Error("Local workspace is missing");

    const remote = await readRemoteTasks(getSupabaseClient(), userId, signal);
    const reconciled = reconcileCloudTasks(
      local.value.state.items,
      remote,
      checkpoint.value.snapshot,
      local.value.state.history
    );

    if (reconciled.status === "conflict") {
      throw new CloudSyncConflictError();
    }

    const focusedIndex =
      reconciled.items.length === 0
        ? -1
        : Math.min(
            Math.max(local.value.state.focusedIndex, 0),
            reconciled.items.length - 1
          );

    const list = {
      ...local.value,
      state: {
        ...local.value.state,
        items: reconciled.items,
        history: reconciled.history,
        focusedIndex,
      },
    };

    const channel = openListSync(
      () => {},
      (error) => console.error("Task synchronization failed.", error),
      key
    );

    try {
      const result = await saveReconciledSyncState(
        key,
        local.revision,
        checkpoint.revision,
        list,
        reconciled.snapshot,
        signal
      );

      if (result.status === "conflict") {
        throw new Error(
          "Workspace or checkpoint changed during synchronization"
        );
      }

      if (result.status === "unchanged") return;

      try {
        channel.notify();
      } catch (error) {
        throw new Error("Reconciliation was saved, but notification failed", {
          cause: error,
        });
      }
    } finally {
      channel.close();
    }
  });
}

type OperationKind = "create" | "update" | "delete";

function nextOperation(plan: SyncPlan): OperationKind | null {
  if (plan.created.length > 0) return "create";
  if (plan.updated.length > 0) return "update";
  if (plan.deleted.length > 0) return "delete";
  return null;
}

function sendPendingOperation(
  userId: string,
  kind: OperationKind,
  signal: AbortSignal
): Promise<void> {
  switch (kind) {
    case "create":
      return sendPendingCloudCreate(userId, signal);
    case "update":
      return sendPendingCloudUpdate(userId, signal);
    case "delete":
      return sendPendingCloudDelete(userId, signal);
  }
}

export async function synchronizeAccountStep(
  userId: string,
  signal: AbortSignal
): Promise<"idle" | "more-work"> {
  signal.throwIfAborted();

  const key = accountListKey(userId);
  if (!isActiveWorkspace(key)) {
    throw new Error("A different workspace is active");
  }
  let checkpoint = await readSyncCheckpoint(key);
  if (!checkpoint) throw new Error("Initial checkpoint is missing");

  const status = await waitForPendingWrites();
  signal.throwIfAborted();
  if (status !== "ok" || hasUnsettledWorkspace()) {
    throw new Error("Local workspace is not settled");
  }

  if (checkpoint.value.pending) {
    await sendPendingOperation(userId, checkpoint.value.pending.kind, signal);
    return "more-work";
  }

  await reconcileAccountTasks(userId, signal);
  signal.throwIfAborted();

  checkpoint = await readSyncCheckpoint(key);
  signal.throwIfAborted();
  if (!checkpoint) throw new Error("Sync checkpoint disappeared");

  if (checkpoint.value.pending) {
    await sendPendingOperation(userId, checkpoint.value.pending.kind, signal);
    return "more-work";
  }

  if (hasUnsettledWorkspace()) {
    throw new Error("Local workspace changed during synchronization");
  }

  const plan = planSync(
    useListStore.getState().items,
    checkpoint.value.snapshot
  );
  const kind = nextOperation(plan);

  if (!kind) return "idle";

  await prepareCloudOperation(key, checkpoint, status, kind);
  signal.throwIfAborted();
  await sendPendingOperation(userId, kind, signal);

  return "more-work";
}

let synchronizationRunning = false;

let synchronizationFinished: Promise<void> = Promise.resolve();

export function waitForAccountSynchronization(): Promise<void> {
  return synchronizationFinished;
}

export async function synchronizeAccount(
  userId: string,
  signal: AbortSignal
): Promise<void> {
  signal.throwIfAborted();

  if (synchronizationRunning) {
    throw new Error("Synchronization already running");
  }

  synchronizationRunning = true;
  let finish = () => {};

  synchronizationFinished = new Promise<void>((resolve) => {
    finish = resolve;
  });

  try {
    while (true) {
      signal.throwIfAborted();

      const result = await synchronizeAccountStep(userId, signal);

      signal.throwIfAborted();
      if (result === "idle") return;
    }
  } finally {
    synchronizationRunning = false;
    finish();
  }
}
