import {
  fromRemoteTask,
  toRemoteTask,
  type RemoteTaskRow,
  type TaskPayload,
} from "./remoteTasks";
import type { Item, Snapshot } from "./types/useListStore.types";

export interface SyncedTask {
  revision: number;
  fingerprint: string;
  deleted?: true;
}

export type SyncSnapshot = Record<string, SyncedTask>;

export interface SyncPlan {
  created: Item[];
  updated: { item: Item; revision: number; restore?: true }[];
  deleted: { id: string; revision: number }[];
}

export function fingerprintOfPayload(task: TaskPayload): string {
  return JSON.stringify({
    id: task.id,
    text: task.text,
    priority: task.priority,
    category: task.category,
    due_date: task.due_date,
    completed: task.completed,
    completed_at:
      task.completed_at === null
        ? null
        : new Date(task.completed_at).toISOString(),
    time_estimate: task.time_estimate,
    created_at: new Date(task.created_at).toISOString(),
  });
}

export function fingerprintOf(item: Item): string {
  return fingerprintOfPayload(toRemoteTask(item));
}

export function matchesSavedTask(
  sent: TaskPayload,
  saved: RemoteTaskRow
): boolean {
  return (
    saved.deleted_at === null &&
    fingerprintOfPayload(sent) === fingerprintOfPayload(saved)
  );
}

export function planSync(items: Item[], snapshot: SyncSnapshot): SyncPlan {
  const plan: SyncPlan = { created: [], updated: [], deleted: [] };
  const currentIds = new Set<string>();

  for (const item of items) {
    const id = item.taskIdentity;

    if (!id) {
      throw new Error("A task without identity cannot be synchronized");
    }
    if (currentIds.has(id)) {
      throw new Error("Duplicate task identity");
    }

    currentIds.add(id);

    const previous = Object.hasOwn(snapshot, id) ? snapshot[id] : undefined;

    if (!previous) {
      plan.created.push(item);
    } else if (previous.deleted) {
      plan.updated.push({ item, revision: previous.revision, restore: true });
    } else if (previous.fingerprint !== fingerprintOf(item)) {
      plan.updated.push({ item, revision: previous.revision });
    }
  }

  for (const [id, previous] of Object.entries(snapshot)) {
    if (!currentIds.has(id) && !previous.deleted) {
      plan.deleted.push({ id, revision: previous.revision });
    }
  }

  return plan;
}

function indexLocalTasks(items: Item[]): Map<string, Item> {
  const localById = new Map<string, Item>();

  for (const item of items) {
    if (!item.taskIdentity) {
      throw new Error("A task without identity cannot be synchronized");
    }
    if (localById.has(item.taskIdentity)) {
      throw new Error("Duplicate local task identity");
    }
    localById.set(item.taskIdentity, item);
  }

  return localById;
}

export function createInitialSnapshot(
  items: Item[],
  rows: RemoteTaskRow[]
): SyncSnapshot {
  const localById = indexLocalTasks(items);

  const entries: [string, SyncedTask][] = [];
  const remoteIds = new Set<string>();

  for (const row of rows) {
    if (remoteIds.has(row.id)) {
      throw new Error("Duplicate remote task identity");
    }
    remoteIds.add(row.id);

    const local = localById.get(row.id);

    if (row.deleted_at !== null) {
      if (local) throw new Error("Deleted remote task exists locally");

      entries.push([
        row.id,
        {
          revision: row.revision,
          fingerprint: fingerprintOfPayload(row),
          deleted: true,
        },
      ]);
    } else {
      if (!local) {
        throw new Error("Remote task is missing locally");
      }
      if (!matchesSavedTask(toRemoteTask(local), row)) {
        throw new Error("Local and remote task contents differ");
      }
      entries.push([
        row.id,
        {
          revision: row.revision,
          fingerprint: fingerprintOfPayload(row),
        },
      ]);
    }
  }

  return Object.fromEntries(entries);
}

export function classifyIncomingEdit(
  local: Item,
  remote: RemoteTaskRow,
  previous: SyncedTask
): "remote-unchanged" | "apply-remote" | "already-equal" | "conflict" {
  if (local.taskIdentity !== remote.id) {
    throw new Error("Task identities do not match");
  }

  if (previous.deleted || remote.deleted_at !== null) {
    throw new Error("Deleted tasks are not supported by this comparison");
  }

  if (
    !Number.isSafeInteger(previous.revision) ||
    previous.revision < 1 ||
    !Number.isSafeInteger(remote.revision) ||
    remote.revision < previous.revision
  ) {
    throw new Error("Invalid remote revision");
  }

  const remoteFingerprint = fingerprintOfPayload(remote);

  if (
    remote.revision === previous.revision &&
    remoteFingerprint !== previous.fingerprint
  ) {
    throw new Error("Remote content changed without a revision change");
  }

  if (remoteFingerprint === previous.fingerprint) {
    return "remote-unchanged";
  }

  const localFingerprint = fingerprintOf(local);

  if (localFingerprint === remoteFingerprint) return "already-equal";
  if (localFingerprint === previous.fingerprint) return "apply-remote";

  return "conflict";
}

export function prepareIncomingEdit(
  local: Item,
  remote: RemoteTaskRow,
  previous: SyncedTask
):
  | { status: "conflict" }
  | { status: "ready"; item: Item; snapshot: SyncedTask } {
  const decision = classifyIncomingEdit(local, remote, previous);

  if (decision === "conflict") return { status: "conflict" };

  const item =
    decision === "apply-remote"
      ? { ...fromRemoteTask(remote, local.id), selected: local.selected }
      : local;

  return {
    status: "ready",
    item,
    snapshot: {
      revision: remote.revision,
      fingerprint: fingerprintOfPayload(remote),
    },
  };
}

export type InitialSyncConflictChoice = "local" | "remote";

export interface InitialSyncDecision {
  choice: InitialSyncConflictChoice;
  remoteRevision: number;
}

export interface InitialSyncConflict {
  id: string;
  local: Item | null;
  remote: RemoteTaskRow;
}

export type InitialSyncResult =
  | { status: "conflict"; conflicts: InitialSyncConflict[] }
  | {
      status: "ready";
      items: Item[];
      history: Snapshot[];
      snapshot: SyncSnapshot;
    };

interface InitialSyncState {
  localById: Map<string, Item>;
  mergedById: Map<string, Item>;
  orderedIds: string[];
  entries: [string, SyncedTask][];
  conflicts: InitialSyncConflict[];
  nextLocalId: number;
  history: readonly Snapshot[];
  historicalTaskIds: Set<string>;
  cloudTasksToKeep: Item[];
  acceptedRemoteDeletions: Set<string>;
}

function choiceForCurrentRevision(
  row: RemoteTaskRow,
  decisions: ReadonlyMap<string, InitialSyncDecision>
): InitialSyncConflictChoice | undefined {
  const decision = decisions.get(row.id);

  if (!decision) return undefined;
  if (decision.remoteRevision !== row.revision) return undefined;

  return decision.choice;
}

function taskIdentityOf(item: Item): string {
  if (!item.taskIdentity) {
    throw new Error("A task without identity cannot be synchronized");
  }
  return item.taskIdentity;
}

function createInitialSyncState(
  items: Item[],
  history: readonly Snapshot[]
): InitialSyncState {
  const localById = indexLocalTasks(items);
  const allItems = [...items, ...history.flatMap((snapshot) => snapshot.items)];

  const highestId = allItems.reduce(
    (highest, item) => Math.max(highest, item.id),
    0
  );

  return {
    localById,
    mergedById: new Map(localById),
    orderedIds: items.map(taskIdentityOf),
    entries: [],
    conflicts: [],
    nextLocalId: highestId + 1,
    history,
    historicalTaskIds: new Set(
      history.flatMap((snapshot) => snapshot.items.map(taskIdentityOf))
    ),
    cloudTasksToKeep: [],
    acceptedRemoteDeletions: new Set(),
  };
}

function addActiveSnapshotEntry(row: RemoteTaskRow, state: InitialSyncState) {
  state.entries.push([
    row.id,
    {
      revision: row.revision,
      fingerprint: fingerprintOfPayload(row),
    },
  ]);
}

function addDeletedSnapshotEntry(row: RemoteTaskRow, state: InitialSyncState) {
  state.entries.push([
    row.id,
    {
      revision: row.revision,
      fingerprint: fingerprintOfPayload(row),
      deleted: true,
    },
  ]);
}

function reconcileDeletedRemoteTask(
  row: RemoteTaskRow,
  local: Item | undefined,
  choice: InitialSyncConflictChoice | undefined,
  state: InitialSyncState
) {
  if (local && choice === undefined) {
    state.conflicts.push({ id: row.id, local, remote: row });
    return;
  }

  if (local && choice === "remote") {
    state.mergedById.delete(row.id);
    state.acceptedRemoteDeletions.add(row.id);
  }

  addDeletedSnapshotEntry(row, state);
}

function allocateLocalId(state: InitialSyncState): number {
  if (!Number.isSafeInteger(state.nextLocalId)) {
    throw new TypeError("Task ID limit reached");
  }

  const id = state.nextLocalId;
  state.nextLocalId += 1;
  return id;
}

function cloudChoiceLocalId(local: Item, state: InitialSyncState): number {
  const idUsedByAnotherTask = state.history.some((snapshot) =>
    snapshot.items.some(
      (task) => task.id === local.id && task.taskIdentity !== local.taskIdentity
    )
  );

  if (idUsedByAnotherTask) return allocateLocalId(state);
  return local.id;
}

function importRemoteTask(row: RemoteTaskRow, state: InitialSyncState): Item {
  const item = fromRemoteTask(row, allocateLocalId(state));

  state.mergedById.set(row.id, item);
  state.orderedIds.push(row.id);

  return item;
}

function reconcileActiveRemoteTask(
  row: RemoteTaskRow,
  local: Item | undefined,
  choice: InitialSyncConflictChoice | undefined,
  state: InitialSyncState
) {
  if (!local) {
    state.cloudTasksToKeep.push(importRemoteTask(row, state));
    addActiveSnapshotEntry(row, state);
    return;
  }

  if (matchesSavedTask(toRemoteTask(local), row)) {
    addActiveSnapshotEntry(row, state);
    return;
  }

  if (choice === undefined) {
    state.conflicts.push({ id: row.id, local, remote: row });
    return;
  }

  if (choice === "remote") {
    const localId = cloudChoiceLocalId(local, state);
    const cloudTask = {
      ...fromRemoteTask(row, localId),
      selected: local.selected,
    };

    state.mergedById.set(row.id, cloudTask);
    state.cloudTasksToKeep.push(cloudTask);
  }

  addActiveSnapshotEntry(row, state);
}

function reconcileLocallyDeletedTask(
  row: RemoteTaskRow,
  choice: InitialSyncConflictChoice | undefined,
  state: InitialSyncState
) {
  if (choice === undefined) {
    state.conflicts.push({ id: row.id, local: null, remote: row });
    return;
  }

  if (choice === "remote") {
    state.cloudTasksToKeep.push(importRemoteTask(row, state));
  }

  addActiveSnapshotEntry(row, state);
}

function reconcileRemoteTask(
  row: RemoteTaskRow,
  choice: InitialSyncConflictChoice | undefined,
  state: InitialSyncState
) {
  const local = state.localById.get(row.id);

  if (row.deleted_at !== null) {
    reconcileDeletedRemoteTask(row, local, choice, state);
    return;
  }

  if (local === undefined && state.historicalTaskIds.has(row.id)) {
    reconcileLocallyDeletedTask(row, choice, state);
    return;
  }

  reconcileActiveRemoteTask(row, local, choice, state);
}

function addUniqueRemoteTaskId(id: string, remoteIds: Set<string>) {
  if (remoteIds.has(id)) {
    throw new Error("Duplicate remote task identity");
  }
  remoteIds.add(id);
}

function updateUndoHistory(
  snapshot: Snapshot,
  state: InitialSyncState
): Snapshot {
  const cloudTasksByIdentity = new Map(
    state.cloudTasksToKeep.map((task) => [taskIdentityOf(task), task])
  );

  const tasksInHistory = snapshot.items
    .filter((task) => !state.acceptedRemoteDeletions.has(taskIdentityOf(task)))
    .map((task) => {
      const cloudTask = cloudTasksByIdentity.get(taskIdentityOf(task));

      if (!cloudTask) return task;

      return { ...cloudTask, selected: task.selected };
    });

  const identitiesInHistory = new Set(tasksInHistory.map(taskIdentityOf));
  const missingCloudTasks = state.cloudTasksToKeep
    .filter((task) => !identitiesInHistory.has(taskIdentityOf(task)))
    .map((task) => ({ ...task }));

  const items = [...tasksInHistory, ...missingCloudTasks];
  const taskWasRemoved = tasksInHistory.length !== snapshot.items.length;

  if (!taskWasRemoved) {
    return { ...snapshot, items };
  }

  if (items.length === 0) {
    return { ...snapshot, items, focusedIndex: -1 };
  }

  const lastIndex = items.length - 1;
  const focusedIndex = Math.max(0, Math.min(snapshot.focusedIndex, lastIndex));

  return { ...snapshot, items, focusedIndex };
}

export function reconcileInitialTasks(
  items: Item[],
  rows: RemoteTaskRow[],
  history: readonly Snapshot[],
  choices: ReadonlyMap<string, InitialSyncDecision> = new Map()
): InitialSyncResult {
  const state = createInitialSyncState(items, history);
  const remoteIds = new Set<string>();

  for (const row of rows) {
    addUniqueRemoteTaskId(row.id, remoteIds);
    reconcileRemoteTask(row, choiceForCurrentRevision(row, choices), state);
  }

  if (state.conflicts.length > 0) {
    return { status: "conflict", conflicts: state.conflicts };
  }

  return {
    status: "ready",
    items: state.orderedIds.flatMap((id) => {
      const item = state.mergedById.get(id);
      return item ? [item] : [];
    }),
    snapshot: Object.fromEntries(state.entries),
    history: history.map((entry) => updateUndoHistory(entry, state)),
  };
}

export function assertCloudTaskUnchanged(
  cloudTask: RemoteTaskRow,
  previous: SyncedTask
): void {
  if (cloudTask.revision !== previous.revision) {
    throw new Error("Remote task changed; reconciliation required");
  }

  const cloudTaskIsDeleted = cloudTask.deleted_at !== null;
  const checkpointIsDeleted = previous.deleted === true;

  if (cloudTaskIsDeleted !== checkpointIsDeleted) {
    throw new Error("Remote task changed; reconciliation required");
  }

  if (fingerprintOfPayload(cloudTask) !== previous.fingerprint) {
    throw new Error("Remote task changed; reconciliation required");
  }
}

export function reconcileCloudTasks(
  items: Item[],
  rows: RemoteTaskRow[],
  previous: SyncSnapshot,
  history: readonly Snapshot[]
): InitialSyncResult {
  const state = createInitialSyncState(items, history);
  const remoteIds = new Set<string>();
  const updates = new Map<string, Item>();
  const snapshots: [string, SyncedTask][] = [];
  const conflicts: InitialSyncConflict[] = [];

  function addConflict(remote: RemoteTaskRow, local?: Item) {
    conflicts.push({ id: remote.id, local: local ?? null, remote });
  }

  function addNewRemoteTask(remote: RemoteTaskRow, local?: Item) {
    if (local || state.historicalTaskIds.has(remote.id)) {
      addConflict(remote, local);
      return;
    }

    if (!Number.isSafeInteger(remote.revision) || remote.revision < 1) {
      throw new Error("Invalid remote revision");
    }

    const imported = importRemoteTask(remote, state);
    state.cloudTasksToKeep.push(imported);
    snapshots.push([
      remote.id,
      {
        revision: remote.revision,
        fingerprint: fingerprintOfPayload(remote),
      },
    ]);
  }

  function applyRemoteDeletion(
    remote: RemoteTaskRow,
    base: SyncedTask,
    local?: Item
  ) {
    if (
      !Number.isSafeInteger(base.revision) ||
      base.revision < 1 ||
      !Number.isSafeInteger(remote.revision) ||
      remote.revision <= base.revision
    ) {
      throw new Error("Invalid remote revision");
    }

    const localChanged = local && fingerprintOf(local) !== base.fingerprint;
    const historyChanged = history.some((entry) => {
      const historical = indexLocalTasks(entry.items).get(remote.id);
      return historical && fingerprintOf(historical) !== base.fingerprint;
    });

    if (localChanged || historyChanged) {
      addConflict(remote, local);
      return;
    }

    state.acceptedRemoteDeletions.add(remote.id);
    snapshots.push([
      remote.id,
      {
        revision: remote.revision,
        fingerprint: fingerprintOfPayload(remote),
        deleted: true,
      },
    ]);
  }

  function keepLocalDeletion(remote: RemoteTaskRow, base: SyncedTask) {
    if (
      !Number.isSafeInteger(base.revision) ||
      base.revision < 1 ||
      !Number.isSafeInteger(remote.revision) ||
      remote.revision < base.revision
    ) {
      throw new Error("Invalid remote revision");
    }

    const fingerprint = fingerprintOfPayload(remote);

    if (remote.revision === base.revision && fingerprint !== base.fingerprint) {
      throw new Error("Remote content changed without a revision change");
    }

    if (remote.revision !== base.revision) {
      addConflict(remote);
      return;
    }

    snapshots.push([remote.id, base]);
  }

  function reconcileEdit(remote: RemoteTaskRow, local: Item, base: SyncedTask) {
    const result = prepareIncomingEdit(local, remote, base);

    if (result.status === "conflict") {
      addConflict(remote, local);
      return;
    }

    const remoteEditApplied = result.item !== local;

    if (remoteEditApplied) {
      updates.set(remote.id, {
        ...result.item,
        id: cloudChoiceLocalId(local, state),
      });
    }
    snapshots.push([remote.id, result.snapshot]);
  }

  function keepKnownDeletion(
    remote: RemoteTaskRow,
    base: SyncedTask,
    local?: Item
  ) {
    if (
      !Number.isSafeInteger(base.revision) ||
      base.revision < 1 ||
      !Number.isSafeInteger(remote.revision) ||
      remote.revision < base.revision
    ) {
      throw new Error("Invalid remote revision");
    }

    if (
      remote.revision === base.revision &&
      fingerprintOfPayload(remote) !== base.fingerprint
    ) {
      throw new Error("Remote content changed without a revision change");
    }

    if (remote.revision !== base.revision) {
      addConflict(remote, local);
      return;
    }

    snapshots.push([remote.id, base]);
  }

  function applyRemoteRestoration(
    remote: RemoteTaskRow,
    base: SyncedTask,
    local?: Item
  ) {
    if (
      !Number.isSafeInteger(base.revision) ||
      base.revision < 1 ||
      !Number.isSafeInteger(remote.revision) ||
      remote.revision <= base.revision
    ) {
      throw new Error("Invalid remote revision");
    }

    if (!local) {
      addNewRemoteTask(remote);
      return;
    }

    if (!matchesSavedTask(toRemoteTask(local), remote)) {
      addConflict(remote, local);
      return;
    }

    snapshots.push([
      remote.id,
      {
        revision: remote.revision,
        fingerprint: fingerprintOfPayload(remote),
      },
    ]);
  }

  function rememberRemoteDeletion(remote: RemoteTaskRow, local?: Item) {
    if (local || state.historicalTaskIds.has(remote.id)) {
      addConflict(remote, local);
      return;
    }

    if (!Number.isSafeInteger(remote.revision) || remote.revision < 1) {
      throw new Error("Invalid remote revision");
    }

    snapshots.push([
      remote.id,
      {
        revision: remote.revision,
        fingerprint: fingerprintOfPayload(remote),
        deleted: true,
      },
    ]);
  }

  rows.forEach((remote) => {
    addUniqueRemoteTaskId(remote.id, remoteIds);

    const local = state.localById.get(remote.id);
    const base = Object.hasOwn(previous, remote.id)
      ? previous[remote.id]
      : undefined;

    if (!base && remote.deleted_at !== null) {
      rememberRemoteDeletion(remote, local);
      return;
    }

    if (!base && remote.deleted_at === null) {
      addNewRemoteTask(remote, local);
      return;
    }

    if (base?.deleted && remote.deleted_at === null) {
      applyRemoteRestoration(remote, base, local);
      return;
    }

    if (base?.deleted && remote.deleted_at !== null) {
      keepKnownDeletion(remote, base, local);
      return;
    }

    if (base && !base.deleted && remote.deleted_at !== null) {
      applyRemoteDeletion(remote, base, local);
      return;
    }

    if (!local && base && !base.deleted && remote.deleted_at === null) {
      keepLocalDeletion(remote, base);
      return;
    }

    if (!local || !base || base.deleted || remote.deleted_at !== null) {
      throw new Error("Cloud reconciliation currently supports edits only");
    }

    reconcileEdit(remote, local, base);
  });

  if (Object.keys(previous).some((id) => !remoteIds.has(id))) {
    throw new Error("A previously synchronized remote task is missing");
  }

  if (conflicts.length > 0) return { status: "conflict", conflicts };

  return {
    status: "ready",
    items: [
      ...items
        .filter(
          (item) => !state.acceptedRemoteDeletions.has(taskIdentityOf(item))
        )
        .map((item) => updates.get(taskIdentityOf(item)) ?? item),
      ...state.cloudTasksToKeep,
    ],
    history: updateCloudHistory(history, updates, state.localById).map(
      (entry) => updateUndoHistory(entry, state)
    ),
    snapshot: Object.fromEntries(snapshots),
  };
}

function rebaseUndoItem(historical: Item, previous: Item, remote: Item): Item {
  const previousCompletedAt = previous.completedAt
    ? Date.parse(previous.completedAt)
    : null;
  const remoteCompletedAt = remote.completedAt
    ? Date.parse(remote.completedAt)
    : null;
  const completionChanged =
    previous.completed !== remote.completed ||
    previousCompletedAt !== remoteCompletedAt;

  return {
    ...historical,
    id: remote.id,
    text: previous.text === remote.text ? historical.text : remote.text,
    priority:
      previous.priority === remote.priority
        ? historical.priority
        : remote.priority,
    category:
      previous.category === remote.category
        ? historical.category
        : remote.category,
    dueDate:
      previous.dueDate === remote.dueDate ? historical.dueDate : remote.dueDate,
    timeEstimate:
      previous.timeEstimate === remote.timeEstimate
        ? historical.timeEstimate
        : remote.timeEstimate,
    completed: completionChanged ? remote.completed : historical.completed,
    completedAt: completionChanged
      ? remote.completedAt
      : historical.completedAt,
  };
}

function updateCloudHistory(
  history: readonly Snapshot[],
  updates: ReadonlyMap<string, Item>,
  localById: ReadonlyMap<string, Item>
): Snapshot[] {
  return history.map((entry) => {
    const existingIds = new Set(entry.items.map(taskIdentityOf));

    const items = entry.items.map((historical) => {
      const id = taskIdentityOf(historical);
      const remote = updates.get(id);
      if (!remote) return historical;

      const previous = localById.get(id);
      if (!previous) throw new Error("Missing local task for history update");

      return rebaseUndoItem(historical, previous, remote);
    });

    updates.forEach((remote, id) => {
      if (!existingIds.has(id)) items.push({ ...remote });
    });

    return { ...entry, items };
  });
}
