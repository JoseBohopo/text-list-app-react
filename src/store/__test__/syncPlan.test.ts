import { expect, it } from "vitest";
import {
  classifyIncomingEdit,
  createInitialSnapshot,
  fingerprintOf,
  matchesSavedTask,
  planSync,
  prepareIncomingEdit,
  reconcileCloudTasks,
  reconcileInitialTasks,
  type InitialSyncDecision,
  type InitialSyncResult,
  type SyncSnapshot,
} from "../syncPlan";
import { toRemoteTask } from "../remoteTasks";
import { confirmPendingTask, type SyncCheckpoint } from "../syncCheckpoint";
import type { Item } from "../types/useListStore.types";

function task(id: number, identity: string, text = "Task"): Item {
  return {
    id,
    taskIdentity: identity,
    text,
    selected: false,
    priority: "medium",
    category: "personal",
    completed: false,
    createdAt: "2026-12-09T09:00:00.000Z",
  };
}

function snapshotOf(item: Item, revision = 1): SyncSnapshot {
  if (!item.taskIdentity) {
    throw new Error("Missing task identity");
  }

  return {
    [item.taskIdentity]: {
      revision,
      fingerprint: fingerprintOf(item),
    },
  };
}

it("plans a new task for creation", () => {
  const item = task(1, "a");

  expect(planSync([item], {})).toEqual({
    created: [item],
    updated: [],
    deleted: [],
  });
});

it("does nothing when a task has not changed", () => {
  const item = task(1, "a");

  expect(planSync([item], snapshotOf(item))).toEqual({
    created: [],
    updated: [],
    deleted: [],
  });
});

it("includes the previous revision when a task is edited", () => {
  const before = task(1, "a", "Old");
  const edited = task(1, "a", "New");

  expect(planSync([edited], snapshotOf(before, 4))).toEqual({
    created: [],
    updated: [{ item: edited, revision: 4 }],
    deleted: [],
  });
});

it("includes the previous revision when a task is removed", () => {
  const item = task(1, "a");

  expect(planSync([], snapshotOf(item, 7))).toEqual({
    created: [],
    updated: [],
    deleted: [{ id: "a", revision: 7 }],
  });
});

it("does not sync a screen-only selection change", () => {
  const item = task(1, "a");

  expect(planSync([{ ...item, selected: true }], snapshotOf(item))).toEqual({
    created: [],
    updated: [],
    deleted: [],
  });
});

it("refuses to plan a task without identity", () => {
  const item = { ...task(1, "a"), taskIdentity: undefined };

  expect(() => planSync([item], {})).toThrow(
    "A task without identity cannot be synchronized"
  );
});

it("refuses two tasks with the same identity", () => {
  expect(() => planSync([task(1, "a"), task(2, "a")], {})).toThrow(
    "Duplicate task identity"
  );
});

it("plans different task changes independently", () => {
  const before = task(1, "a", "Old");
  const edited = task(1, "a", "New");
  const removed = task(2, "b");
  const created = task(3, "c");

  const snapshot = {
    ...snapshotOf(before, 4),
    ...snapshotOf(removed, 7),
  };

  expect(planSync([edited, created], snapshot)).toEqual({
    created: [created],
    updated: [{ item: edited, revision: 4 }],
    deleted: [{ id: "b", revision: 7 }],
  });
});

it("treats equivalent timestamps as the same task", () => {
  const local = {
    ...task(1, "a"),
    completed: true,
    completedAt: "2026-12-09T09:05:00.000Z",
  };
  const remote = {
    ...local,
    createdAt: "2026-12-09T10:00:00+01:00",
    completedAt: "2026-12-09T10:05:00+01:00",
  };

  expect(planSync([local], snapshotOf(remote, 3))).toEqual({
    created: [],
    updated: [],
    deleted: [],
  });
});

it("compares the sent task with the saved task", () => {
  const sent = toRemoteTask(task(1, "a"));
  const saved = {
    ...sent,
    created_at: "2026-12-09T10:00:00+01:00",
    revision: 3,
    deleted_at: null,
  };

  expect(matchesSavedTask(sent, saved)).toBe(true);
  expect(matchesSavedTask(sent, { ...saved, text: "Different" })).toBe(false);
  expect(matchesSavedTask(sent, { ...saved, id: "b" })).toBe(false);
  expect(
    matchesSavedTask(sent, { ...saved, deleted_at: "2026-12-10T00:00:00Z" })
  ).toBe(false);
});

it("keeps a later edit pending after confirming an earlier one", () => {
  const before = task(1, "a", "Old");
  const sent = task(1, "a", "Sent");
  const current = task(1, "a", "Edited again");

  const checkpoint: SyncCheckpoint = {
    snapshot: snapshotOf(before, 4),
    pending: {
      kind: "update",
      operationId: "operation-1",
      task: toRemoteTask(sent),
      expectedRevision: 4,
    },
  };
  const saved = { ...toRemoteTask(sent), revision: 5, deleted_at: null };

  const confirmed = confirmPendingTask(checkpoint, "operation-1", saved);

  expect(confirmed.pending).toBeNull();
  expect(planSync([current], confirmed.snapshot).updated).toEqual([
    { item: current, revision: 5 },
  ]);
});

it("refuses a response for a different operation or different content", () => {
  const sent = task(1, "a");
  const checkpoint: SyncCheckpoint = {
    snapshot: {},
    pending: {
      kind: "create",
      operationId: "operation-1",
      task: toRemoteTask(sent),
    },
  };
  const saved = { ...toRemoteTask(sent), revision: 1, deleted_at: null };

  expect(() => confirmPendingTask(checkpoint, "other", saved)).toThrow(
    "Pending operation changed"
  );
  expect(() =>
    confirmPendingTask(checkpoint, "operation-1", { ...saved, text: "Other" })
  ).toThrow("Saved task differs from pending task");
});

it("plans restoring a task deleted in the cloud", () => {
  const item = task(1, "a");
  const snapshot: SyncSnapshot = {
    a: { revision: 5, fingerprint: fingerprintOf(item), deleted: true },
  };

  expect(planSync([item], snapshot)).toEqual({
    created: [],
    updated: [{ item, revision: 5, restore: true }],
    deleted: [],
  });
});

it("does not delete an already deleted task again", () => {
  const item = task(1, "a");
  const snapshot: SyncSnapshot = {
    a: { revision: 5, fingerprint: fingerprintOf(item), deleted: true },
  };

  expect(planSync([], snapshot)).toEqual({
    created: [],
    updated: [],
    deleted: [],
  });
});

it("records a confirmed deletion so the task can be restored", () => {
  const item = task(1, "a");
  const checkpoint: SyncCheckpoint = {
    snapshot: snapshotOf(item, 4),
    pending: {
      kind: "delete",
      operationId: "delete-1",
      id: "a",
      expectedRevision: 4,
    },
  };
  const saved = {
    ...toRemoteTask(item),
    revision: 5,
    deleted_at: "2026-12-10T00:00:00Z",
  };

  const confirmed = confirmPendingTask(checkpoint, "delete-1", saved);

  expect(confirmed).toEqual({
    snapshot: {
      a: { revision: 5, fingerprint: fingerprintOf(item), deleted: true },
    },
    pending: null,
  });
  expect(planSync([item], confirmed.snapshot).updated).toEqual([
    { item, revision: 5, restore: true },
  ]);
});

it("refuses an invalid deletion response", () => {
  const item = task(1, "a");
  const checkpoint: SyncCheckpoint = {
    snapshot: snapshotOf(item, 4),
    pending: {
      kind: "delete",
      operationId: "delete-1",
      id: "a",
      expectedRevision: 4,
    },
  };
  const saved = {
    ...toRemoteTask(item),
    revision: 5,
    deleted_at: "2026-12-10T00:00:00Z",
  };

  for (const invalid of [
    { ...saved, id: "b" },
    { ...saved, revision: 6 },
    { ...saved, deleted_at: null },
    { ...saved, text: "Different" },
  ]) {
    expect(() => confirmPendingTask(checkpoint, "delete-1", invalid)).toThrow();
  }
});

it("confirms a restoration and keeps later edits pending", () => {
  const item = task(1, "a");
  const later = task(1, "a", "Edited later");
  const checkpoint: SyncCheckpoint = {
    snapshot: {
      a: { revision: 5, fingerprint: fingerprintOf(item), deleted: true },
    },
    pending: {
      kind: "update",
      operationId: "restore-1",
      task: toRemoteTask(item),
      expectedRevision: 5,
      restore: true,
    },
  };
  const saved = { ...toRemoteTask(item), revision: 6, deleted_at: null };

  const confirmed = confirmPendingTask(checkpoint, "restore-1", saved);

  expect(confirmed.pending).toBeNull();
  expect(planSync([later], confirmed.snapshot).updated).toEqual([
    { item: later, revision: 6 },
  ]);
});

it("rejects a restoration when the previous task was not deleted", () => {
  const item = task(1, "a");
  const checkpoint: SyncCheckpoint = {
    snapshot: snapshotOf(item, 5),
    pending: {
      kind: "update",
      operationId: "restore-1",
      task: toRemoteTask(item),
      expectedRevision: 5,
      restore: true,
    },
  };
  const saved = { ...toRemoteTask(item), revision: 6, deleted_at: null };

  expect(() => confirmPendingTask(checkpoint, "restore-1", saved)).toThrow(
    "Unexpected checkpoint snapshot"
  );
});

it("builds an initial snapshot only when cloud tasks match locally", () => {
  const existing = task(1, "a", "Sync test");
  const localOnly = task(2, "b", "Prueba local");
  const remote = {
    ...toRemoteTask(existing),
    revision: 1,
    deleted_at: null,
  };

  expect(createInitialSnapshot([existing, localOnly], [remote])).toEqual(
    snapshotOf(existing)
  );

  expect(() => createInitialSnapshot([localOnly], [remote])).toThrow(
    "Remote task is missing locally"
  );

  expect(() =>
    createInitialSnapshot(
      [{ ...existing, text: "Changed" }, localOnly],
      [remote]
    )
  ).toThrow("Local and remote task contents differ");
});

it("compares incoming edits against the common snapshot", () => {
  const original = task(1, "a", "Original");
  const previous = snapshotOf(original, 1).a;
  const remote = {
    ...toRemoteTask(original),
    text: "Remote edit",
    revision: 2,
    deleted_at: null,
  };

  expect(classifyIncomingEdit(original, remote, previous)).toBe("apply-remote");
  expect(
    classifyIncomingEdit({ ...original, text: "Local edit" }, remote, previous)
  ).toBe("conflict");
  expect(
    classifyIncomingEdit({ ...original, text: "Remote edit" }, remote, previous)
  ).toBe("already-equal");

  const unchangedRemote = {
    ...toRemoteTask(original),
    revision: 1,
    deleted_at: null,
  };
  expect(
    classifyIncomingEdit(
      { ...original, text: "Local edit" },
      unchangedRemote,
      previous
    )
  ).toBe("remote-unchanged");

  expect(() =>
    classifyIncomingEdit(original, { ...remote, revision: 1 }, previous)
  ).toThrow("Remote content changed without a revision change");
});

it("prepares a remote edit without losing local selection", () => {
  const local = { ...task(1, "a", "Original"), selected: true };
  const remoteItem = { ...local, text: "Remote edit" };
  const remote = { ...toRemoteTask(remoteItem), revision: 2, deleted_at: null };

  expect(prepareIncomingEdit(local, remote, snapshotOf(local, 1).a)).toEqual({
    status: "ready",
    item: remoteItem,
    snapshot: snapshotOf(remoteItem, 2).a,
  });
});

it("does not prepare an overwrite when both sides changed", () => {
  const original = task(1, "a", "Original");
  const local = { ...original, text: "Local edit" };
  const remote = {
    ...toRemoteTask(original),
    text: "Remote edit",
    revision: 2,
    deleted_at: null,
  };

  expect(prepareIncomingEdit(local, remote, snapshotOf(original, 1).a)).toEqual(
    {
      status: "conflict",
    }
  );
});

it("preserves a local-only edit when remote content is unchanged", () => {
  const original = task(1, "a", "Original");
  const local = { ...original, text: "Local edit" };
  const remote = {
    ...toRemoteTask(original),
    revision: 2,
    deleted_at: null,
  };

  expect(prepareIncomingEdit(local, remote, snapshotOf(original, 1).a)).toEqual(
    {
      status: "ready",
      item: local,
      snapshot: snapshotOf(original, 2).a,
    }
  );
});

it("keeps local-only tasks and imports remote-only tasks", () => {
  const local = task(1, "local", "Local task");
  const remote = task(2, "remote", "Remote task");
  const row = {
    ...toRemoteTask(remote),
    revision: 1,
    deleted_at: null,
  };

  const result = reconcileInitialTasks([local], [row], []);

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected a ready result");

  expect(result.items.map((item) => item.text)).toEqual([
    "Local task",
    "Remote task",
  ]);
  expect(planSync(result.items, result.snapshot).created).toEqual([local]);
});

it("requires a choice when both sides changed the same task", () => {
  const local = task(1, "same", "Local version");
  const row = {
    ...toRemoteTask(local),
    text: "Cloud version",
    revision: 2,
    deleted_at: null,
  };

  expect(reconcileInitialTasks([local], [row], [])).toMatchObject({
    status: "conflict",
    conflicts: [{ id: "same" }],
  });

  const result = reconcileInitialTasks(
    [local],
    [row],
    [],
    new Map([["same", { choice: "remote", remoteRevision: row.revision }]])
  );

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected a ready result");
  expect(result.items[0].text).toBe("Cloud version");
});

it("keeps a local task when the cloud version is deleted and local is chosen", () => {
  const local = task(1, "same", "Local version");
  const row = {
    ...toRemoteTask(local),
    revision: 4,
    deleted_at: "2026-12-10T00:00:00.000Z",
  };

  const result = reconcileInitialTasks(
    [local],
    [row],
    [],
    new Map([["same", { choice: "local", remoteRevision: row.revision }]])
  );

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected a ready result");

  expect(result.items).toEqual([local]);
  expect(planSync(result.items, result.snapshot).updated).toEqual([
    { item: local, revision: 4, restore: true },
  ]);
});

it("rejects a local task without a stable identity", () => {
  const legacy = { ...task(1, "old"), taskIdentity: undefined };

  expect(() => reconcileInitialTasks([legacy], [], [])).toThrow(
    "A task without identity cannot be synchronized"
  );
});

it("does not reuse an ID held by undo history", () => {
  const local = task(1, "local");
  const deleted = task(2, "deleted");
  const remote = task(3, "remote");
  const row = { ...toRemoteTask(remote), revision: 1, deleted_at: null };

  const result = reconcileInitialTasks(
    [local],
    [row],
    [{ items: [local, deleted], focusedIndex: 0 }]
  );

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected a ready result");

  expect(result.items.find((item) => item.taskIdentity === "remote")?.id).toBe(
    3
  );
});

it("asks before restoring a locally deleted task from the cloud", () => {
  const deleted = task(1, "same", "Deleted locally");
  const history = [{ items: [deleted], focusedIndex: 0 }];
  const row = {
    ...toRemoteTask(deleted),
    revision: 2,
    deleted_at: null,
  };

  expect(reconcileInitialTasks([], [row], history)).toMatchObject({
    status: "conflict",
    conflicts: [{ id: "same", local: null }],
  });

  const keepDeletion = reconcileInitialTasks(
    [],
    [row],
    history,
    new Map([["same", { choice: "local", remoteRevision: row.revision }]])
  );

  expect(keepDeletion.status).toBe("ready");
  if (keepDeletion.status !== "ready") throw new Error("Expected ready");

  expect(keepDeletion.items).toEqual([]);
  expect(planSync(keepDeletion.items, keepDeletion.snapshot).deleted).toEqual([
    { id: "same", revision: 2 },
  ]);

  const restore = reconcileInitialTasks(
    [],
    [row],
    history,
    new Map([["same", { choice: "remote", remoteRevision: row.revision }]])
  );

  expect(restore.status).toBe("ready");
  if (restore.status !== "ready") throw new Error("Expected ready");

  expect(restore.items[0].taskIdentity).toBe("same");
  expect(planSync(restore.items, restore.snapshot).deleted).toEqual([]);
});

it("keeps a cloud-only task when undoing an earlier local action", () => {
  const local = task(1, "local");
  const remote = task(2, "remote");
  const history = [{ items: [], focusedIndex: -1 }];
  const row = { ...toRemoteTask(remote), revision: 1, deleted_at: null };

  const result: InitialSyncResult = reconcileInitialTasks(
    [local],
    [row],
    history
  );

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected ready");

  expect(result.history[0].items.map((item) => item.taskIdentity)).toEqual([
    "remote",
  ]);
  expect(planSync(result.history[0].items, result.snapshot).deleted).toEqual(
    []
  );
  expect(history[0].items).toEqual([]);
});

it("does not restore an accepted cloud deletion through undo", () => {
  const deleted = task(1, "deleted");
  const other = task(2, "other");
  const history = [
    { items: [deleted, other], focusedIndex: 1 },
    { items: [deleted], focusedIndex: 0 },
  ];
  const row = {
    ...toRemoteTask(deleted),
    revision: 3,
    deleted_at: "2026-12-10T00:00:00.000Z",
  };

  const result = reconcileInitialTasks(
    [deleted, other],
    [row],
    history,
    new Map([["deleted", { choice: "remote", remoteRevision: row.revision }]])
  );

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected ready");

  expect(result.items).toEqual([other]);
  expect(result.history).toEqual([
    { items: [other], focusedIndex: 0 },
    { items: [], focusedIndex: -1 },
  ]);
  expect(planSync(result.history[0].items, result.snapshot).updated).toEqual(
    []
  );
  expect(history[0].items).toEqual([deleted, other]);
});

it("keeps the chosen cloud task when undoing earlier actions", () => {
  const deleted = task(1, "same", "Old local version");
  const history = [
    { items: [], focusedIndex: -1 },
    { items: [deleted], focusedIndex: 0 },
  ];
  const row = {
    ...toRemoteTask(deleted),
    text: "Cloud version",
    revision: 2,
    deleted_at: null,
  };

  const result = reconcileInitialTasks(
    [],
    [row],
    history,
    new Map([["same", { choice: "remote", remoteRevision: row.revision }]])
  );

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected ready");

  expect(result.history[0].items).toEqual(result.items);
  expect(result.history[1].items).toEqual(result.items);

  result.history.forEach((entry) => {
    expect(planSync(entry.items, result.snapshot).deleted).toEqual([]);
  });
});

it("keeps the chosen cloud edit without reusing another task's ID", () => {
  const local = task(1, "same", "Local version");
  const other = {
    ...task(1, "other"),
    createdAt: "2026-12-08T09:00:00.000Z",
  };
  const history = [
    { items: [local], focusedIndex: 0 },
    { items: [other], focusedIndex: 0 },
  ];
  const row = {
    ...toRemoteTask(local),
    text: "Cloud version",
    revision: 2,
    deleted_at: null,
  };

  const result = reconcileInitialTasks(
    [local],
    [row],
    history,
    new Map([["same", { choice: "remote", remoteRevision: row.revision }]])
  );

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected ready");

  expect(result.items[0]).toMatchObject({
    id: 2,
    text: "Cloud version",
  });
  expect(result.history[0].items[0].text).toBe("Cloud version");
  expect(result.history[1].items.map((item) => item.id)).toEqual([1, 2]);

  result.history.forEach((entry) => {
    const plan = planSync(entry.items, result.snapshot);
    expect(plan.updated).toEqual([]);
    expect(plan.deleted).toEqual([]);
  });
});

it("asks again when the cloud task changed after the decision", () => {
  const local = task(1, "same", "Local version");
  const changedCloudTask = {
    ...toRemoteTask(local),
    text: "New cloud version",
    revision: 3,
    deleted_at: null,
  };
  const decisions: ReadonlyMap<string, InitialSyncDecision> = new Map([
    ["same", { choice: "remote", remoteRevision: 2 }],
  ]);

  const result = reconcileInitialTasks(
    [local],
    [changedCloudTask],
    [],
    decisions
  );

  expect(result).toMatchObject({
    status: "conflict",
    conflicts: [{ id: "same", remote: changedCloudTask }],
  });
});

it("applies a remote edit and preserves the undo history", () => {
  const original = task(1, "a", "Original");
  const remoteItem = { ...original, text: "Remote edit" };
  const remote = { ...toRemoteTask(remoteItem), revision: 2, deleted_at: null };

  const result = reconcileCloudTasks(
    [original],
    [remote],
    snapshotOf(original),
    [{ items: [original], focusedIndex: 0 }]
  );

  expect(result).toMatchObject({
    status: "ready",
    items: [remoteItem],
    history: [{ items: [remoteItem], focusedIndex: 0 }],
    snapshot: snapshotOf(remoteItem, 2),
  });
});

it("keeps a local edit when the remote task is unchanged", () => {
  const original = task(1, "a", "Original");
  const local = { ...original, text: "Local edit" };
  const remote = { ...toRemoteTask(original), revision: 1, deleted_at: null };

  const result = reconcileCloudTasks(
    [local],
    [remote],
    snapshotOf(original),
    []
  );

  expect(result).toMatchObject({
    status: "ready",
    items: [local],
    snapshot: snapshotOf(original),
  });
});

it("reports a conflict when both sides edited the same task", () => {
  const original = task(1, "a", "Original");
  const local = { ...original, text: "Local edit" };
  const remote = {
    ...toRemoteTask(original),
    text: "Remote edit",
    revision: 2,
    deleted_at: null,
  };

  expect(
    reconcileCloudTasks([local], [remote], snapshotOf(original), [])
  ).toMatchObject({ status: "conflict" });
});

it("keeps new local tasks pending for upload", () => {
  const saved = task(1, "a");
  const created = task(2, "b");
  const remote = { ...toRemoteTask(saved), revision: 1, deleted_at: null };

  const result = reconcileCloudTasks(
    [saved, created],
    [remote],
    snapshotOf(saved),
    []
  );

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected ready");

  expect(planSync(result.items, result.snapshot).created).toEqual([created]);
});

it("rejects a missing previously synchronized remote task", () => {
  const saved = task(1, "a");

  expect(() => reconcileCloudTasks([saved], [], snapshotOf(saved), [])).toThrow(
    "A previously synchronized remote task is missing"
  );
});

it("imports a remote task without colliding with undo history", () => {
  const saved = task(1, "a");
  const old = task(5, "old");
  const incoming = task(2, "b", "Remote task");
  const rows = [
    { ...toRemoteTask(saved), revision: 1, deleted_at: null },
    { ...toRemoteTask(incoming), revision: 1, deleted_at: null },
  ];

  const result = reconcileCloudTasks([saved], rows, snapshotOf(saved), [
    { items: [saved, old], focusedIndex: 0 },
  ]);

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected ready");

  expect(result.items[1]).toMatchObject({ id: 6, text: "Remote task" });
  expect(result.history[0].items.map((item) => item.id)).toEqual([1, 5, 6]);
  expect(planSync(result.items, result.snapshot).created).toEqual([]);
});

it("keeps a local deletion pending when the remote task is unchanged", () => {
  const saved = task(1, "a");
  const remote = { ...toRemoteTask(saved), revision: 1, deleted_at: null };
  const history = [{ items: [saved], focusedIndex: 0 }];

  const result = reconcileCloudTasks([], [remote], snapshotOf(saved), history);

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected ready");

  expect(planSync(result.items, result.snapshot).deleted).toEqual([
    { id: "a", revision: 1 },
  ]);
  expect(result.history).toEqual(history);
});

it("reports a conflict when a locally deleted task changed remotely", () => {
  const saved = task(1, "a");
  const remote = {
    ...toRemoteTask(saved),
    text: "Remote edit",
    revision: 2,
    deleted_at: null,
  };

  expect(
    reconcileCloudTasks([], [remote], snapshotOf(saved), [])
  ).toMatchObject({
    status: "conflict",
  });
});

it("applies a remote deletion to the list and undo history", () => {
  const saved = task(1, "a");
  const remote = {
    ...toRemoteTask(saved),
    revision: 2,
    deleted_at: "2026-12-10T09:00:00.000Z",
  };

  const result = reconcileCloudTasks([saved], [remote], snapshotOf(saved), [
    { items: [saved], focusedIndex: 0 },
  ]);

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected ready");

  expect(result.items).toEqual([]);
  expect(result.history).toEqual([{ items: [], focusedIndex: -1 }]);
  expect(planSync(result.items, result.snapshot).deleted).toEqual([]);
});

it("reports a conflict when a remotely deleted task has local edits", () => {
  const saved = task(1, "a");
  const local = { ...saved, text: "Local edit" };
  const remote = {
    ...toRemoteTask(saved),
    revision: 2,
    deleted_at: "2026-12-10T09:00:00.000Z",
  };

  expect(
    reconcileCloudTasks([local], [remote], snapshotOf(saved), [])
  ).toMatchObject({
    status: "conflict",
  });
});

it("keeps a known remote deletion", () => {
  const saved = task(1, "a");
  const remote = {
    ...toRemoteTask(saved),
    revision: 2,
    deleted_at: "2026-12-10T09:00:00.000Z",
  };
  const snapshot = {
    a: { ...snapshotOf(saved, 2).a, deleted: true as const },
  };

  const result = reconcileCloudTasks([], [remote], snapshot, []);

  expect(result).toMatchObject({
    status: "ready",
    items: [],
    snapshot,
  });
});

it("keeps a local restoration pending", () => {
  const saved = task(1, "a");
  const remote = {
    ...toRemoteTask(saved),
    revision: 2,
    deleted_at: "2026-12-10T09:00:00.000Z",
  };
  const snapshot = {
    a: { ...snapshotOf(saved, 2).a, deleted: true as const },
  };

  const result = reconcileCloudTasks([saved], [remote], snapshot, []);

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected ready");

  expect(planSync(result.items, result.snapshot).updated).toEqual([
    { item: saved, revision: 2, restore: true },
  ]);
});

it("imports a task restored remotely", () => {
  const saved = task(1, "a");
  const remote = { ...toRemoteTask(saved), revision: 3, deleted_at: null };
  const snapshot = {
    a: { ...snapshotOf(saved, 2).a, deleted: true as const },
  };

  const result = reconcileCloudTasks([], [remote], snapshot, []);

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected ready");

  expect(result.items[0]).toMatchObject({ taskIdentity: "a" });
  expect(planSync(result.items, result.snapshot)).toEqual({
    created: [],
    updated: [],
    deleted: [],
  });
});

it("reports a conflict if a local restoration differs", () => {
  const saved = task(1, "a");
  const local = { ...saved, text: "Local edit" };
  const remote = { ...toRemoteTask(saved), revision: 3, deleted_at: null };
  const snapshot = {
    a: { ...snapshotOf(saved, 2).a, deleted: true as const },
  };

  expect(reconcileCloudTasks([local], [remote], snapshot, [])).toMatchObject({
    status: "conflict",
  });
});

it("records a new remote deletion without creating a local task", () => {
  const saved = task(1, "a");
  const remote = {
    ...toRemoteTask(saved),
    revision: 2,
    deleted_at: "2026-12-10T09:00:00.000Z",
  };

  const result = reconcileCloudTasks([], [remote], {}, []);

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected ready");

  expect(result.items).toEqual([]);
  expect(result.snapshot.a).toMatchObject({ revision: 2, deleted: true });
  expect(planSync(result.items, result.snapshot).deleted).toEqual([]);
});

it("keeps a remote edit when undo history predates the task", () => {
  const original = task(1, "a", "Original");
  const other = task(1, "other");
  const remote = {
    ...toRemoteTask(original),
    text: "Remote edit",
    revision: 2,
    deleted_at: null,
  };

  const result = reconcileCloudTasks(
    [original],
    [remote],
    snapshotOf(original),
    [
      { items: [], focusedIndex: -1 },
      { items: [other], focusedIndex: 0 },
    ]
  );

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected ready");

  expect(result.items).toMatchObject([
    { id: 2, taskIdentity: "a", text: "Remote edit" },
  ]);
  expect(result.history[1].items).toMatchObject([
    { id: 1, taskIdentity: "other" },
    { id: 2, taskIdentity: "a", text: "Remote edit" },
  ]);

  result.history.forEach((entry) => {
    expect(planSync(entry.items, result.snapshot).deleted).toEqual([]);
  });
});

it("preserves unrelated undo changes when applying a remote edit", () => {
  const original = {
    ...task(1, "a", "Original"),
    completed: true,
    completedAt: "2026-12-09T10:00:00.000Z",
  };
  const earlier = {
    ...original,
    text: "Earlier text",
    priority: "high" as const,
    completed: false,
    completedAt: undefined,
  };
  const remote = {
    ...toRemoteTask(original),
    text: "Remote edit",
    completed_at: "2026-12-09T10:00:00+00:00",
    revision: 2,
    deleted_at: null,
  };

  const result = reconcileCloudTasks(
    [original],
    [remote],
    snapshotOf(original),
    [{ items: [earlier], focusedIndex: 0 }]
  );

  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected ready");

  expect(result.history[0].items).toEqual([
    { ...earlier, text: "Remote edit" },
  ]);
  expect(
    planSync(result.history[0].items, result.snapshot).updated
  ).toMatchObject([
    { item: { text: "Remote edit", priority: "high", completed: false } },
  ]);
});
