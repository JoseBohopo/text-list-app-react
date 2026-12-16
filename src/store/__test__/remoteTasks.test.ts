import { expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import {
  fromRemoteTask,
  insertRemoteTask,
  toRemoteTask,
  updateRemoteTask,
  readRemoteTask,
  type RemoteTaskRow,
  deleteRemoteTask,
  readRemoteTasks,
} from "../remoteTasks";
import type { Item } from "../types/useListStore.types";
import { isDateString, isRecord } from "../validation";

const userId = "22222222-2222-4222-8222-222222222222";

const item: Item = {
  id: 7,
  taskIdentity: "11111111-1111-4111-8111-111111111111",
  text: "Buy milk",
  selected: true,
  priority: "high",
  category: "shopping",
  dueDate: "2026-12-24",
  completed: true,
  completedAt: "2026-12-10T10:00:00.000Z",
  timeEstimate: "30min",
  createdAt: "2026-12-09T09:00:00.000Z",
};

const row: RemoteTaskRow = {
  id: item.taskIdentity!,
  text: item.text,
  priority: "high",
  category: "shopping",
  due_date: "2026-12-24",
  completed: true,
  completed_at: "2026-12-10T10:00:00.000Z",
  time_estimate: "30min",
  created_at: item.createdAt,
  revision: 3,
  deleted_at: null,
};

function requestUrl(input: RequestInfo | URL): URL {
  if (typeof input === "string") return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

it("round-trips a task without the screen-only selection or local id", () => {
  const restored = fromRemoteTask(toRemoteTask(item) as RemoteTaskRow, 42);

  expect(restored).toEqual({ ...item, id: 42, selected: false });
});

it("maps only task data, never the owner", () => {
  expect(Object.keys(toRemoteTask(item)).sort()).toEqual(
    [
      "category",
      "completed",
      "completed_at",
      "created_at",
      "due_date",
      "id",
      "priority",
      "text",
      "time_estimate",
    ].sort()
  );
});

it("maps empty optional fields to null and back to undefined", () => {
  const minimal: Item = {
    id: 1,
    taskIdentity: item.taskIdentity,
    text: "Minimal",
    selected: false,
    priority: "low",
    category: "other",
    completed: false,
    createdAt: item.createdAt,
  };

  const payload = toRemoteTask(minimal);

  expect(payload.due_date).toBeNull();
  expect(payload.completed_at).toBeNull();
  expect(payload.time_estimate).toBeNull();

  const restored = fromRemoteTask(payload as RemoteTaskRow, 1);

  expect(restored.dueDate).toBeUndefined();
  expect(restored.completedAt).toBeUndefined();
  expect(restored.timeEstimate).toBeUndefined();
});

it("refuses to sync a task without identity", () => {
  expect(() => toRemoteTask({ ...item, taskIdentity: undefined })).toThrow(
    "without identity"
  );
});

it("rejects invalid priority or category from the server", () => {
  expect(() => fromRemoteTask({ ...row, priority: "urgent" }, 1)).toThrow(
    "Invalid task"
  );
  expect(() => fromRemoteTask({ ...row, category: "games" }, 1)).toThrow(
    "Invalid task"
  );
});

function testClient(response: unknown, status = 200, count?: number) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(JSON.stringify(response), {
      status,
      headers: {
        "Content-Type": "application/json",
        ...(count === undefined ? {} : { "Content-Range": `0-0/${count}` }),
      },
    })
  );

  const client = createClient("https://example.test", "test-key", {
    global: { fetch: fetchMock },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return { client, fetchMock };
}

it("updates only the expected revision of a non-deleted task", async () => {
  const { client, fetchMock } = testClient([{ ...row, revision: 4 }]);

  await expect(
    updateRemoteTask(client, userId, toRemoteTask(item), 3)
  ).resolves.toEqual({
    status: "updated",
    task: { ...row, revision: 4 },
  });

  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, options] = fetchMock.mock.calls[0];
  const query = new URL(String(requestUrl(url))).searchParams;

  expect(options?.method).toBe("PATCH");
  expect(query.get("id")).toBe(`eq.${item.taskIdentity}`);
  expect(query.get("revision")).toBe("eq.3");
  expect(query.get("deleted_at")).toBe("is.null");
  expect(query.get("user_id")).toBe(`eq.${userId}`);
});

it("reports when no task was updated", async () => {
  const { client } = testClient(null);

  await expect(
    updateRemoteTask(client, userId, toRemoteTask(item), 3)
  ).resolves.toEqual({
    status: "not-updated",
  });
});

it("surfaces server errors", async () => {
  const { client } = testClient({ message: "Server error" }, 500);

  await expect(
    updateRemoteTask(client, userId, toRemoteTask(item), 3)
  ).rejects.toMatchObject({
    message: "Server error",
  });
});

it("rejects an unexpected revision from the server", async () => {
  const { client } = testClient([{ ...row, revision: 99 }]);

  await expect(
    updateRemoteTask(client, userId, toRemoteTask(item), 3)
  ).rejects.toThrow("Invalid revision received from the server");
});

it("inserts a task and returns its first revision", async () => {
  const { client, fetchMock } = testClient({ ...row, revision: 1 });

  await expect(
    insertRemoteTask(client, userId, toRemoteTask(item))
  ).resolves.toEqual({ ...row, revision: 1 });

  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, options] = fetchMock.mock.calls[0];

  if (typeof options?.body !== "string") {
    throw new Error("Expected a JSON request body");
  }

  expect(new URL(String(requestUrl(url))).pathname).toBe("/rest/v1/tasks");
  expect(options?.method).toBe("POST");
  expect(JSON.parse(options.body)).toEqual({
    ...toRemoteTask(item),
    user_id: userId,
  });
});

it("reports a duplicate ID instead of treating it as success", async () => {
  const { client } = testClient(
    { code: "23505", message: "Duplicate ID" },
    409
  );

  await expect(
    insertRemoteTask(client, userId, toRemoteTask(item))
  ).rejects.toMatchObject({
    code: "23505",
  });
});

it("rejects an unexpected initial revision", async () => {
  const { client } = testClient({ ...row, revision: 2 });

  await expect(
    insertRemoteTask(client, userId, toRemoteTask(item))
  ).rejects.toThrow("Invalid revision received from the server");
});

it("reads a task for the expected account", async () => {
  const { client, fetchMock } = testClient([row]);

  await expect(readRemoteTask(client, userId, row.id)).resolves.toEqual(row);

  const [url] = fetchMock.mock.calls[0];
  const query = requestUrl(url).searchParams;

  expect(query.get("id")).toBe(`eq.${row.id}`);
  expect(query.get("user_id")).toBe(`eq.${userId}`);
});

it("returns null when no accessible task is found", async () => {
  const { client } = testClient([]);

  await expect(readRemoteTask(client, userId, row.id)).resolves.toBeNull();
});

it("rejects invalid data received from the server", async () => {
  const { client } = testClient([{ ...row, created_at: "invalid" }]);

  await expect(readRemoteTask(client, userId, row.id)).rejects.toThrow(
    "Invalid task received from the server"
  );
});

it("returns the task actually saved after an update", async () => {
  const saved = {
    ...row,
    created_at: "2026-12-08T09:00:00.000Z",
    revision: 4,
  };
  const { client } = testClient([saved]);

  await expect(
    updateRemoteTask(client, userId, toRemoteTask(item), 3)
  ).resolves.toEqual({ status: "updated", task: saved });
});

it("returns the task actually saved after an insert", async () => {
  const saved = { ...row, revision: 1 };
  const { client } = testClient(saved);

  await expect(
    insertRemoteTask(client, userId, toRemoteTask(item))
  ).resolves.toEqual(saved);
});

it("deletes only the expected revision for the expected account", async () => {
  const saved = {
    ...row,
    revision: 4,
    deleted_at: "2026-12-10T00:00:00Z",
  };
  const { client, fetchMock } = testClient([saved]);

  await expect(deleteRemoteTask(client, userId, row.id, 3)).resolves.toEqual({
    status: "deleted",
    task: saved,
  });

  const [url, options] = fetchMock.mock.calls[0];
  const query = requestUrl(url).searchParams;

  expect(options?.method).toBe("PATCH");
  expect(query.get("id")).toBe(`eq.${row.id}`);
  expect(query.get("user_id")).toBe(`eq.${userId}`);
  expect(query.get("revision")).toBe("eq.3");
  expect(query.get("deleted_at")).toBe("is.null");

  if (typeof options?.body !== "string") {
    throw new Error("Expected a JSON request body");
  }
  const body: unknown = JSON.parse(options.body);

  if (!isRecord(body)) {
    throw new Error("Expected a JSON object");
  }

  expect(Object.keys(body)).toEqual(["deleted_at"]);
  expect(isDateString(body.deleted_at)).toBe(true);
});

it("does not claim success when no task was deleted", async () => {
  const { client } = testClient(null);

  await expect(deleteRemoteTask(client, userId, row.id, 3)).resolves.toEqual({
    status: "not-deleted",
  });
});

it("rejects a response that was not deleted", async () => {
  const { client } = testClient([{ ...row, revision: 4 }]);

  await expect(deleteRemoteTask(client, userId, row.id, 3)).rejects.toThrow(
    "Expected a deleted task"
  );
});

it("restores only a deleted task at the expected revision", async () => {
  const saved = { ...row, revision: 4 };
  const { client, fetchMock } = testClient([saved]);
  const payload = toRemoteTask(item);

  await expect(
    updateRemoteTask(client, userId, payload, 3, "restore")
  ).resolves.toEqual({ status: "updated", task: saved });

  const [url, options] = fetchMock.mock.calls[0];
  const query = requestUrl(url).searchParams;

  expect(options?.method).toBe("PATCH");
  expect(query.get("id")).toBe(`eq.${row.id}`);
  expect(query.get("user_id")).toBe(`eq.${userId}`);
  expect(query.get("revision")).toBe("eq.3");
  expect(query.get("deleted_at")).toBe("not.is.null");

  if (typeof options?.body !== "string") {
    throw new Error("Expected a JSON request body");
  }
  const body: unknown = JSON.parse(options.body);
  const { id, ...changes } = payload;

  expect(id).toBe(row.id);
  expect(body).toEqual({ ...changes, deleted_at: null });
});

it("does not claim success when a task was not restored", async () => {
  const { client } = testClient(null);

  await expect(
    updateRemoteTask(client, userId, toRemoteTask(item), 3, "restore")
  ).resolves.toEqual({ status: "not-updated" });
});

it("reads the complete task list for the expected account", async () => {
  const { client, fetchMock } = testClient([row], 200, 1);

  await expect(readRemoteTasks(client, userId)).resolves.toEqual([row]);

  const [url] = fetchMock.mock.calls[0];
  expect(requestUrl(url).searchParams.get("user_id")).toBe(`eq.${userId}`);
});

it("rejects an incomplete task list", async () => {
  const { client } = testClient([row], 200, 2);

  await expect(readRemoteTasks(client, userId)).rejects.toThrow(
    "Incomplete task list received from the server"
  );
});

it("aborts the task list request", async () => {
  const controller = new AbortController();
  const fetchMock = vi.fn<typeof fetch>(
    (_input, init) =>
      new Promise((_, reject) => {
        const signal = init?.signal;
        if (!signal) {
          reject(new Error("Expected an abort signal"));
          return;
        }

        if (signal.aborted) {
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new DOMException("Aborted", "AbortError")
          );
          return;
        }

        signal.addEventListener(
          "abort",
          () =>
            reject(
              signal.reason instanceof Error
                ? signal.reason
                : new DOMException("Aborted", "AbortError")
            ),
          { once: true }
        );
      })
  );

  const client = createClient("https://example.test", "test-key", {
    global: { fetch: fetchMock },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const reading = readRemoteTasks(client, userId, controller.signal);

  await vi.waitFor(() => {
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  controller.abort();

  await expect(reading).rejects.toMatchObject({ name: "AbortError" });
  expect(fetchMock).toHaveBeenCalledOnce();
});

it("rejects invalid task data returned by cloud writes", async () => {
  const invalid = { ...row, created_at: "invalid" };

  await expect(
    updateRemoteTask(testClient([invalid]).client, userId, toRemoteTask(item), 3)
  ).rejects.toThrow("Invalid task received from the server");

  await expect(
    insertRemoteTask(testClient(invalid).client, userId, toRemoteTask(item))
  ).rejects.toThrow("Invalid task received from the server");

  await expect(
    deleteRemoteTask(testClient([invalid]).client, userId, row.id, 3)
  ).rejects.toThrow("Invalid task received from the server");
});

it("rejects invalid revisions before updating or deleting", async () => {
  const { client, fetchMock } = testClient(null);

  await expect(
    updateRemoteTask(client, userId, toRemoteTask(item), 0)
  ).rejects.toThrow("Invalid expected revision");

  await expect(deleteRemoteTask(client, userId, row.id, 0)).rejects.toThrow(
    "Invalid expected revision"
  );

  expect(fetchMock).not.toHaveBeenCalled();
});

it("rejects an unexpected revision after deletion", async () => {
  const { client } = testClient([
    { ...row, revision: 99, deleted_at: "2026-12-10T00:00:00Z" },
  ]);

  await expect(deleteRemoteTask(client, userId, row.id, 3)).rejects.toThrow(
    "Invalid revision received from the server"
  );
});

it("rejects an invalid task in the remote list", async () => {
  const { client } = testClient([{ ...row, created_at: "invalid" }], 200, 1);

  await expect(readRemoteTasks(client, userId)).rejects.toThrow(
    "Invalid task received from the server"
  );
});