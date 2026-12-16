import type { SupabaseClient } from "@supabase/supabase-js";
import { accountListKey, readList } from "./indexedDbStorage";
import { readRemoteTasks, type RemoteTaskRow } from "./remoteTasks";
import { saveInitialSyncState, saveSyncCheckpoint } from "./syncCheckpoint";
import {
  createInitialSnapshot,
  reconcileInitialTasks,
  type InitialSyncDecision,
} from "./syncPlan";
import {
  hasUnsettledWorkspace,
  useListStore,
  withInitialSyncReservation,
} from "./useListStore";
import type { PersistenceStatus } from "./usePersistenceStatus";
import type { PersistedList } from "./validatePersistedState";
import { openListSync } from "./listSync";

export async function initializeCloudCheckpoint(
  userId: string,
  rows: RemoteTaskRow[],
  status: PersistenceStatus
): Promise<void> {
  if (status !== "ok" || hasUnsettledWorkspace()) {
    throw new Error("Local workspace is not settled");
  }

  const snapshot = createInitialSnapshot(useListStore.getState().items, rows);

  const result = await saveSyncCheckpoint(accountListKey(userId), null, {
    snapshot,
    pending: null,
  });

  if (result.status === "conflict") {
    throw new Error("A sync checkpoint already exists");
  }
}

export async function prepareInitialSync(
  client: SupabaseClient,
  userId: string,
  signal?: AbortSignal
) {
  const accountKey = accountListKey(userId);
  const localRecord = await readList(accountKey);
  const remoteRows = await readInitialRemoteTasks(client, userId, signal);

  const localList: PersistedList = localRecord?.value ?? {
    state: {
      items: [],
      focusedIndex: 0,
      history: [],
      filters: { search: "", showCompleted: true },
    },
    version: 0,
  };

  const result = reconcileInitialTasks(
    localList.state.items,
    remoteRows,
    localList.state.history
  );

  return { userId, localRecord, localList, remoteRows, result };
}

export async function reviewInitialSync(
  client: SupabaseClient,
  prepared: Awaited<ReturnType<typeof prepareInitialSync>>,
  decisions: ReadonlyMap<string, InitialSyncDecision> = new Map(),
  signal?: AbortSignal
) {
  const accountKey = accountListKey(prepared.userId);
  const current = await readList(accountKey);
  const expectedRevision = prepared.localRecord?.revision ?? null;

  if ((current?.revision ?? null) !== expectedRevision) {
    return { status: "local-changed" as const };
  }

  for (const [id, decision] of decisions) {
    const conflict =
      prepared.result.status === "conflict"
        ? prepared.result.conflicts.find((item) => item.id === id)
        : undefined;

    if (conflict?.remote.revision !== decision.remoteRevision) {
      throw new Error("Decision does not match the prepared conflict");
    }
  }

  const remoteRows = await readInitialRemoteTasks(
    client,
    prepared.userId,
    signal
  );

  return {
    status: "reviewed" as const,
    localRevision: expectedRevision,
    localList: prepared.localList,
    remoteRows,
    result: reconcileInitialTasks(
      prepared.localList.state.items,
      remoteRows,
      prepared.localList.state.history,
      decisions
    ),
  };
}

export async function savePreparedInitialSync(
  client: SupabaseClient,
  prepared: Awaited<ReturnType<typeof prepareInitialSync>>,
  signal: AbortSignal,
  decisions: ReadonlyMap<string, InitialSyncDecision> = new Map()
) {
  return withInitialSyncReservation(
    accountListKey(prepared.userId),
    async () => {
      signal.throwIfAborted();
      const reviewed = await reviewInitialSync(
        client,
        prepared,
        decisions,
        signal
      );
      signal.throwIfAborted();

      if (reviewed.status === "local-changed") {
        return reviewed;
      }

      if (reviewed.result.status === "conflict") {
        return {
          status: "remote-conflict" as const,
          conflicts: reviewed.result.conflicts,
        };
      }

      const { items, history, snapshot } = reviewed.result;
      const focusedIndex =
        items.length === 0
          ? -1
          : Math.min(reviewed.localList.state.focusedIndex, items.length - 1);

      const list: PersistedList = {
        ...reviewed.localList,
        state: {
          ...reviewed.localList.state,
          items,
          history,
          focusedIndex,
        },
      };

      const accountKey = accountListKey(prepared.userId);
      const sync = openListSync(
        () => {},
        (error) => console.error("Task synchronization failed.", error),
        accountKey
      );

      try {
        const saved = await saveInitialSyncState(
          accountKey,
          reviewed.localRevision,
          list,
          snapshot,
          signal
        );

        if (saved.status === "conflict") {
          return { status: "storage-conflict" as const };
        }

        try {
          sync.notify();
        } catch (error) {
          throw new InitialSyncNotificationError(error);
        }

        return saved;
      } finally {
        sync.close();
      }
    }
  );
}

export class InitialSyncRemoteError extends Error {
  constructor(cause: unknown) {
    super("Could not read remote tasks", { cause });
  }
}

async function readInitialRemoteTasks(
  client: SupabaseClient,
  userId: string,
  signal?: AbortSignal
): Promise<RemoteTaskRow[]> {
  try {
    return await readRemoteTasks(client, userId, signal);
  } catch (error) {
    signal?.throwIfAborted();
    throw new InitialSyncRemoteError(error);
  }
}

export class InitialSyncNotificationError extends Error {
  constructor(cause: unknown) {
    super("Initial sync was saved, but other tabs could not be notified", {
      cause,
    });
  }
}
