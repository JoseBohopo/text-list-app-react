import type { ListKey } from "./indexedDbStorage";
import { toRemoteTask } from "./remoteTasks";
import {
  readSyncCheckpoint,
  saveSyncCheckpoint,
  type SyncCheckpoint,
} from "./syncCheckpoint";
import { planSync, type SyncPlan } from "./syncPlan";
import { hasUnsettledWorkspace, useListStore } from "./useListStore";
import type { PersistenceStatus } from "./usePersistenceStatus";

type OperationKind = "create" | "update" | "delete";

function pendingFromPlan(
  plan: SyncPlan,
  kind: OperationKind
): NonNullable<SyncCheckpoint["pending"]> {
  switch (kind) {
    case "create": {
      if (plan.created.length === 0) {
        throw new Error("Expected at least one new local task");
      }

      return {
        kind: "create",
        operationId: crypto.randomUUID(),
        task: toRemoteTask(plan.created[0]),
      };
    }

    case "delete": {
      if (plan.deleted.length === 0) {
        throw new Error("Expected at least one deleted local task");
      }

      const deleted = plan.deleted[0];

      return {
        kind: "delete",
        operationId: crypto.randomUUID(),
        id: deleted.id,
        expectedRevision: deleted.revision,
      };
    }

    case "update": {
      if (plan.updated.length === 0) {
        throw new Error("Expected at least one edited local task");
      }

      const update = plan.updated[0];
      const operation = {
        operationId: crypto.randomUUID(),
        task: toRemoteTask(update.item),
        expectedRevision: update.revision,
      };

      if (update.restore) {
        return { kind: "update", ...operation, restore: true };
      }

      return { kind: "update", ...operation };
    }
  }
}

export async function prepareCloudOperation(
  key: ListKey,
  stored: Awaited<ReturnType<typeof readSyncCheckpoint>>,
  status: PersistenceStatus,
  kind: OperationKind
): Promise<void> {
  if (!stored) throw new Error("Initial checkpoint is missing");
  if (stored.value.pending) throw new Error("An operation is already pending");
  if (status !== "ok" || hasUnsettledWorkspace()) {
    throw new Error("Local workspace is not settled");
  }

  const plan = planSync(useListStore.getState().items, stored.value.snapshot);
  const checkpoint: SyncCheckpoint = {
    ...stored.value,
    pending: pendingFromPlan(plan, kind),
  };

  const result = await saveSyncCheckpoint(key, stored.revision, checkpoint);
  if (result.status === "conflict") {
    throw new Error("Checkpoint changed in another tab");
  }
}
