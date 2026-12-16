import type { SupabaseClient } from "@supabase/supabase-js";
import type { Item } from "./types/useListStore.types";
import { isCategory, isDateString, isPriority, isRecord } from "./validation";

const REMOTE_TASK_COLUMNS =
  "id,text,priority,category,due_date,completed,completed_at,time_estimate,created_at,revision,deleted_at";

export interface RemoteTaskRow {
  id: string;
  text: string;
  priority: string;
  category: string;
  due_date: string | null;
  completed: boolean;
  completed_at: string | null;
  time_estimate: Item["timeEstimate"] | null;
  created_at: string;
  revision: number;
  deleted_at: string | null;
}

export type TaskPayload = Omit<RemoteTaskRow, "revision" | "deleted_at">;

export function toRemoteTask(item: Item): TaskPayload {
  if (!item.taskIdentity) {
    throw new Error("A task without identity cannot be synchronized");
  }

  return {
    id: item.taskIdentity,
    text: item.text,
    priority: item.priority,
    category: item.category,
    due_date: item.dueDate ?? null,
    completed: item.completed,
    completed_at: item.completedAt ?? null,
    time_estimate: item.timeEstimate ?? null,
    created_at: item.createdAt,
  };
}

export function fromRemoteTask(row: RemoteTaskRow, localId: number): Item {
  if (!isPriority(row.priority) || !isCategory(row.category)) {
    throw new Error("Invalid task received from the server");
  }

  return {
    id: localId,
    taskIdentity: row.id,
    text: row.text,
    selected: false,
    priority: row.priority,
    category: row.category,
    dueDate: row.due_date ?? undefined,
    completed: row.completed,
    completedAt: row.completed_at ?? undefined,
    timeEstimate: row.time_estimate ?? undefined,
    createdAt: row.created_at,
  };
}

export async function updateRemoteTask(
  client: SupabaseClient,
  expectedUserId: string,
  task: TaskPayload,
  expectedRevision: number,
  operation: "update" | "restore" = "update"
): Promise<
  { status: "updated"; task: RemoteTaskRow } | { status: "not-updated" }
> {
  if (!expectedUserId.trim()) throw new Error("Missing expected user");
  if (!task.id.trim()) throw new Error("Missing task identity");
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    throw new Error("Invalid expected revision");
  }

  const { id, ...changes } = task;
  const query = client
    .from("tasks")
    .update(
      operation === "restore" ? { ...changes, deleted_at: null } : changes
    )
    .eq("id", id)
    .eq("user_id", expectedUserId)
    .eq("revision", expectedRevision);

  const filtered =
    operation === "restore"
      ? query.not("deleted_at", "is", null)
      : query.is("deleted_at", null);

  const { data, error } = await filtered
    .select(REMOTE_TASK_COLUMNS)
    .maybeSingle();

  if (error) throw error;
  if (data === null) return { status: "not-updated" };

  const saved: unknown = data;
  if (!isRemoteTaskRow(saved)) {
    throw new Error("Invalid task received from the server");
  }
  if (saved.id !== id) throw new Error("Unexpected task identity");
  if (saved.revision !== expectedRevision + 1) {
    throw new Error("Invalid revision received from the server");
  }
  if (saved.deleted_at !== null) throw new Error("Unexpected deleted task");

  return { status: "updated", task: saved };
}

export async function insertRemoteTask(
  client: SupabaseClient,
  expectedUserId: string,
  task: TaskPayload
): Promise<RemoteTaskRow> {
  if (!expectedUserId.trim()) throw new Error("Missing expected user");
  if (!task.id.trim()) throw new Error("Missing task identity");

  const { data, error } = await client
    .from("tasks")
    .insert({ ...task, user_id: expectedUserId })
    .select(REMOTE_TASK_COLUMNS)
    .single();

  if (error) throw error;

  const saved: unknown = data;
  if (!isRemoteTaskRow(saved)) {
    throw new Error("Invalid task received from the server");
  }
  if (saved.id !== task.id) throw new Error("Unexpected task identity");
  if (saved.revision !== 1) {
    throw new Error("Invalid revision received from the server");
  }
  if (saved.deleted_at !== null) throw new Error("Unexpected deleted task");

  return saved;
}

function isRemoteTaskRow(value: unknown): value is RemoteTaskRow {
  if (!isRecord(value)) return false;

  return (
    typeof value.id === "string" &&
    value.id.trim().length > 0 &&
    typeof value.text === "string" &&
    typeof value.priority === "string" &&
    isPriority(value.priority) &&
    typeof value.category === "string" &&
    isCategory(value.category) &&
    (value.due_date === null || isDateString(value.due_date)) &&
    typeof value.completed === "boolean" &&
    (value.completed_at === null || isDateString(value.completed_at)) &&
    (value.time_estimate === null ||
      value.time_estimate === "5min" ||
      value.time_estimate === "30min" ||
      value.time_estimate === "1h" ||
      value.time_estimate === "2h+") &&
    isDateString(value.created_at) &&
    typeof value.revision === "number" &&
    Number.isSafeInteger(value.revision) &&
    value.revision > 0 &&
    (value.deleted_at === null || isDateString(value.deleted_at))
  );
}

export async function readRemoteTask(
  client: SupabaseClient,
  expectedUserId: string,
  taskId: string
): Promise<RemoteTaskRow | null> {
  if (!expectedUserId.trim()) {
    throw new Error("Missing expected user");
  }
  if (!taskId.trim()) {
    throw new Error("Missing task identity");
  }

  const { data, error } = await client
    .from("tasks")
    .select(REMOTE_TASK_COLUMNS)
    .eq("id", taskId)
    .eq("user_id", expectedUserId)
    .maybeSingle();

  if (error) throw error;
  if (data === null) return null;

  const result: unknown = data;
  if (!isRemoteTaskRow(result)) {
    throw new Error("Invalid task received from the server");
  }

  return result;
}

export async function deleteRemoteTask(
  client: SupabaseClient,
  expectedUserId: string,
  taskId: string,
  expectedRevision: number
): Promise<
  { status: "deleted"; task: RemoteTaskRow } | { status: "not-deleted" }
> {
  if (!expectedUserId.trim()) throw new Error("Missing expected user");
  if (!taskId.trim()) throw new Error("Missing task identity");
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    throw new Error("Invalid expected revision");
  }

  const { data, error } = await client
    .from("tasks")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", taskId)
    .eq("user_id", expectedUserId)
    .eq("revision", expectedRevision)
    .is("deleted_at", null)
    .select(REMOTE_TASK_COLUMNS)
    .maybeSingle();

  if (error) throw error;
  if (data === null) return { status: "not-deleted" };

  const saved: unknown = data;
  if (!isRemoteTaskRow(saved)) {
    throw new Error("Invalid task received from the server");
  }
  if (saved.id !== taskId) throw new Error("Unexpected task identity");
  if (saved.revision !== expectedRevision + 1) {
    throw new Error("Invalid revision received from the server");
  }
  if (saved.deleted_at === null) {
    throw new Error("Expected a deleted task");
  }

  return { status: "deleted", task: saved };
}

export async function readRemoteTasks(
  client: SupabaseClient,
  expectedUserId: string,
  signal?: AbortSignal
): Promise<RemoteTaskRow[]> {
  if (!expectedUserId.trim()) throw new Error("Missing expected user");

  signal?.throwIfAborted();

  const query = client
    .from("tasks")
    .select(REMOTE_TASK_COLUMNS, { count: "exact" })
    .eq("user_id", expectedUserId);

  const { data, error, count } = await (signal
    ? query.abortSignal(signal)
    : query);

  signal?.throwIfAborted();

  if (error) throw error;

  const result: unknown = data;
  if (!Array.isArray(result)) {
    throw new TypeError("Invalid task list received from the server");
  }

  const rows: unknown[] = result;
  if (count === null || count !== rows.length) {
    throw new Error("Incomplete task list received from the server");
  }

  return rows.map((row) => {
    if (!isRemoteTaskRow(row)) {
      throw new Error("Invalid task received from the server");
    }
    return row;
  });
}
