import { useEffect, useRef, useState } from "react";
import { accountListKey } from "./store/indexedDbStorage";
import { readSyncCheckpoint } from "./store/syncCheckpoint";
import { hasUnsettledWorkspace, useListStore } from "./store/useListStore";
import { waitForPendingWrites } from "./store/usePersistenceStatus";
import { Button } from "./components/ui/Button/Button";
import {
  fromRemoteTask,
  insertRemoteTask,
  readRemoteTasks,
  type RemoteTaskRow,
  type TaskPayload,
} from "./store/remoteTasks";
import { matchesSavedTask } from "./store/syncPlan";
import { getSupabaseClient } from "./utils/supabase";
import { prepareCloudOperation } from "./store/prepareCloudOperation";
import { initializeCloudCheckpoint } from "./store/initializeCloudCheckpoint";
import { sendPendingCloudCreate } from "./store/sendPendingCloudCreate";
import { sendPendingCloudUpdate } from "./store/sendPendingCloudUpdate";

export function CloudPreview({ userId }: { readonly userId: string }) {
  const [tasks, setTasks] = useState<RemoteTaskRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  const sendController = useRef<AbortController | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const controller = sendController?.current;
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller?.abort();
    };
  }, []);

  async function loadIntoEmptyList() {
    setLoading(true);
    setError(null);
    setMessage(null);

    try {
      const rows = await readRemoteTasks(getSupabaseClient(), userId);
      const activeRows = rows.filter((row) => row.deleted_at === null);
      const checkpoint = await readSyncCheckpoint(accountListKey(userId));

      if (!mounted.current) return;

      const local = useListStore.getState();
      if (checkpoint !== null) {
        setError("A sync checkpoint already exists.");
        return;
      }
      if (local.items.length > 0) {
        setError("The local list is not empty.");
        return;
      }

      if (hasUnsettledWorkspace()) {
        setError("The local workspace has unsettled changes.");
        return;
      }

      if (activeRows.length === 0) {
        setError("There are no active cloud tasks to load.");
        return;
      }

      const items = activeRows.map((row, index) =>
        fromRemoteTask(row, index + 1)
      );

      useListStore.setState({ items, focusedIndex: 0, history: [] });

      const status = await waitForPendingWrites();
      if (status !== "ok") {
        throw new Error("Local save was not confirmed");
      }

      if (mounted.current)
        setMessage("Cloud tasks loaded into the local list.");
    } catch (cause) {
      console.error("Could not load tasks into the local list.", cause);
      if (mounted.current) {
        setError(
          "Could not confirm the local save. Check the list before retrying."
        );
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  async function load() {
    setLoading(true);
    setError(null);

    try {
      const rows = await readRemoteTasks(getSupabaseClient(), userId);
      setTasks(rows.filter((row) => row.deleted_at === null));
    } catch (cause) {
      console.error("Could not load cloud tasks.", cause);
      setTasks(null);
      setError("Could not load cloud tasks.");
    } finally {
      setLoading(false);
    }
  }

  async function sendPending(kind: "create" | "update") {
    if (sendController.current) return;

    const controller = new AbortController();
    sendController.current = controller;
    setLoading(true);
    setError(null);
    setMessage(null);

    try {
      if (kind === "create") {
        await sendPendingCloudCreate(userId, controller.signal);
      } else {
        await sendPendingCloudUpdate(userId, controller.signal);
      }
      if (mounted.current) setMessage("Pending task confirmed in the cloud.");
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === "AbortError")) {
        console.error("Could not confirm pending task.", cause);
      }
      if (mounted.current) {
        setError(
          "Could not confirm the task. Check the console before retrying."
        );
      }
    } finally {
      sendController.current = null;
      if (mounted.current) setLoading(false);
    }
  }

  async function initializeCheckpoint() {
    setLoading(true);
    setError(null);
    setMessage(null);

    try {
      const rows = await readRemoteTasks(getSupabaseClient(), userId);
      const status = await waitForPendingWrites();

      if (!mounted.current) return;

      await initializeCloudCheckpoint(userId, rows, status);

      if (mounted.current) setMessage("Initial checkpoint saved.");
    } catch (cause) {
      console.error("Could not initialize sync checkpoint.", cause);
      if (mounted.current) {
        setError("Could not initialize checkpoint. Check the console.");
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  async function prepareOperation(kind: "create" | "update") {
    setLoading(true);
    setError(null);
    setMessage(null);

    try {
      const key = accountListKey(userId);
      const stored = await readSyncCheckpoint(key);
      const status = await waitForPendingWrites();

      if (!mounted.current) return;
      await prepareCloudOperation(key, stored, status, kind);

      if (mounted.current) {
        setMessage(
          `${kind === "create" ? "Create" : "Update"} operation saved as pending.`
        );
      }
    } catch (cause) {
      console.error("Could not prepare operation.", cause);
      if (mounted.current) {
        setError("Could not prepare operation. Check the console.");
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  async function createTestTask() {
    setLoading(true);
    setError(null);

    const task: TaskPayload = {
      id: crypto.randomUUID(),
      text: "Sync test",
      priority: "medium",
      category: "personal",
      due_date: null,
      completed: false,
      completed_at: null,
      time_estimate: null,
      created_at: new Date().toISOString(),
    };

    try {
      const client = getSupabaseClient();
      const saved = await insertRemoteTask(client, userId, task);

      if (!matchesSavedTask(task, saved)) {
        throw new Error("Saved task differs from the test task");
      }

      const rows = await readRemoteTasks(client, userId);
      setTasks(rows.filter((row) => row.deleted_at === null));
    } catch (cause) {
      console.error("Could not confirm the test task.", cause);
      setError(
        "Could not confirm the test task. Check the preview before retrying."
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <section>
      <Button type="button" disabled={loading} onClick={() => void load()}>
        {loading ? "Loading cloud tasks..." : "Preview cloud tasks"}
      </Button>
      {error && <p role="alert">{error}</p>}
      <Button
        type="button"
        disabled={loading}
        onClick={() => void createTestTask()}
      >
        Create cloud test task
      </Button>
      <Button
        type="button"
        disabled={loading}
        onClick={() => void loadIntoEmptyList()}
      >
        Load into empty list
      </Button>
      <Button
        type="button"
        disabled={loading}
        onClick={() => void initializeCheckpoint()}
      >
        Initialize checkpoint
      </Button>
      <Button
        type="button"
        disabled={loading}
        onClick={() => void prepareOperation("create")}
      >
        Prepare local task
      </Button>
      <Button
        type="button"
        disabled={loading}
        onClick={() => void sendPending("update")}
      >
        Send pending edit
      </Button>
      <Button
        type="button"
        disabled={loading}
        onClick={() => void prepareOperation("update")}
      >
        Prepare edited task
      </Button>
      {message && <output>{message}</output>}
      {tasks !== null && (
        <>
          <p>Cloud tasks: {tasks.length}</p>
          <ul>
            {tasks.map((task) => (
              <li key={task.id}>{task.text}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
