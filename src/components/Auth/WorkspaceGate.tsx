import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import appStyles from "../../App.module.css";
import { AppHeader } from "../AppHeader";
import { useAuthSession } from "../../hooks/useAuthSession";
import { accountListKey, LIST_KEY } from "../../store/indexedDbStorage";
import {
  executePendingGuestCopy,
  readPendingGuestCopy,
  finishGuestCopy,
} from "../../store/guestCopyPending";
import type { CopyGuestTasksRequest } from "../../store/guestCopyRequest";
import type { ListKey } from "../../store/indexedDbStorage";
import {
  hasUnsettledWorkspace,
  initializeWorkspace,
  useListStore,
} from "../../store/useListStore";
import { usePersistenceStatus } from "../../store/usePersistenceStatus";
import { WorkspaceTransition } from "./WorkspaceTransition";

import { Button } from "../ui/Button/Button";

import styles from "./WorkspaceGate.module.css";
import { readSyncCheckpoint } from "../../store/syncCheckpoint";
import { getSupabaseClient } from "../../utils/supabase";
import {
  InitialSyncRemoteError,
  prepareInitialSync,
  savePreparedInitialSync,
} from "../../store/initializeCloudCheckpoint";

type Auth = ReturnType<typeof useAuthSession>;

type GateState =
  | { status: "loading" }
  | { status: "ready" | "error" | "startup-error" | "changed"; key: ListKey }
  | {
      status:
        "copying" | "copy-error" | "conflict" | "copied" | "finalization-error";
      key: ListKey;
      request: CopyGuestTasksRequest;
    };

interface WorkspaceGateProps {
  readonly children: (auth: Auth, syncEnabled: boolean) => ReactNode;
}

interface GateContentProps {
  readonly auth: Auth;
  readonly workspaceKey: ListKey | null;
  readonly syncWarning: boolean;
  readonly invalidSession: boolean;
  readonly state: GateState;
  readonly cancelling: boolean;
  readonly retryingSync: boolean;
  readonly retryMessage: string | null;
  readonly cancelError: string | null;
  readonly onRetry: () => void;
  readonly onRetrySync: () => void;
  readonly onCancel: (request: CopyGuestTasksRequest) => void;
  readonly renderChildren: WorkspaceGateProps["children"];
  readonly onCopyAcknowledged: (request: CopyGuestTasksRequest) => void;
}

function CopyRecovery({
  status,
  request,
  cancelling,
  cancelError,
  onCancel,
  onRetry,
}: {
  readonly status: "conflict" | "copy-error";
  readonly request: CopyGuestTasksRequest;
  readonly cancelling: boolean;
  readonly cancelError: string | null;
  readonly onCancel: (request: CopyGuestTasksRequest) => void;
  readonly onRetry: () => void;
}) {
  return (
    <section>
      {status === "conflict" ? (
        <p role="alert">
          Tasks changed. The copy was not performed. Cancel and choose again.
        </p>
      ) : (
        <p role="alert">
          Could not finish copying. Tasks may already have been copied.
        </p>
      )}

      {cancelError === request.operationId && (
        <p role="alert">Could not cancel the copy. Please try again.</p>
      )}

      {status === "copy-error" && (
        <Button type="button" disabled={cancelling} onClick={onRetry}>
          Retry
        </Button>
      )}

      <Button
        type="button"
        variant="secondary"
        disabled={cancelling}
        onClick={() => onCancel(request)}
      >
        {cancelling ? "Cancelling..." : "Cancel copy"}
      </Button>
    </section>
  );
}

function CopySuccess({
  request,
  onAcknowledged,
}: {
  readonly request: CopyGuestTasksRequest;
  readonly onAcknowledged: (request: CopyGuestTasksRequest) => void;
}) {
  useEffect(() => {
    const timer = window.setTimeout(() => onAcknowledged(request), 5000);
    return () => window.clearTimeout(timer);
  }, [request, onAcknowledged]);

  return <output className={styles.copySuccess}>Guest tasks copied.</output>;
}

function WorkspaceLoading({ message }: { readonly message: string }) {
  return (
    <main className={appStyles.app}>
      <section className={appStyles.container} aria-labelledby="main-title">
        <AppHeader />
        <output>{message}</output>
      </section>
    </main>
  );
}

function GateContent({
  auth,
  workspaceKey,
  invalidSession,
  state,
  cancelling,
  cancelError,
  syncWarning,
  retryingSync,
  retryMessage,
  onRetrySync,
  onCancel,
  onRetry,
  renderChildren,
  onCopyAcknowledged,
}: GateContentProps) {
  if (invalidSession) {
    const hasWorkspace = ["ready", "copied", "changed", "error"].includes(
      state.status
    );

    return (
      <>
        <p role="alert">Could not identify the account.</p>
        {hasWorkspace && <CurrentWorkspaceTransition />}
      </>
    );
  }

  if (auth.status === "loading" || workspaceKey === null) {
    return <WorkspaceLoading message="Checking account..." />;
  }

  if (state.status === "loading" || state.key !== workspaceKey) {
    return <WorkspaceLoading message="Loading tasks..." />;
  }

  switch (state.status) {
    case "startup-error":
    case "error":
      return <p role="alert">Could not load tasks. Please reload the page.</p>;

    case "copying":
      return <WorkspaceLoading message="Copying tasks..." />;
    case "finalization-error":
      return (
        <section>
          <p role="alert">
            Could not finish copying. Tasks may already have been copied.
          </p>
          <Button type="button" onClick={() => window.location.reload()}>
            Retry
          </Button>
        </section>
      );

    case "conflict":
    case "copy-error":
      return (
        <CopyRecovery
          status={state.status}
          request={state.request}
          cancelling={cancelling}
          cancelError={cancelError}
          onCancel={onCancel}
          onRetry={onRetry}
        />
      );

    case "changed":
      return <CurrentWorkspaceTransition />;

    case "copied":
    case "ready":
      return (
        <>
          {state.status === "copied" && (
            <CopySuccess
              request={state.request}
              onAcknowledged={onCopyAcknowledged}
            />
          )}
          {syncWarning && (
            <section>
              <p role="alert">
                Could not synchronize tasks. Your tasks remain local.
              </p>
              <Button
                type="button"
                disabled={retryingSync}
                onClick={onRetrySync}
              >
                Retry sync
              </Button>
              {retryMessage && <p role="alert">{retryMessage}</p>}
            </section>
          )}
          {renderChildren(auth, !syncWarning)}
        </>
      );
  }
}

function CurrentWorkspaceTransition() {
  const items = useListStore((state) => state.items);
  const status = usePersistenceStatus((state) => state.status);
  const pendingWrites = usePersistenceStatus((state) => state.pendingWrites);

  return (
    <WorkspaceTransition
      items={items}
      status={status}
      pendingWrites={pendingWrites}
      canContinue={() => !hasUnsettledWorkspace()}
      canDiscard={() => usePersistenceStatus.getState().pendingWrites === 0}
      onContinue={() => window.location.reload()}
    />
  );
}

type PendingCopyResult =
  | { status: "stop" }
  | { status: "continue"; request: CopyGuestTasksRequest | null };

type WorkspaceInitialization = {
  workspaceKey: ListKey;
  userId: string | null;
  signal: AbortSignal;
  isActive: () => boolean;
  setState: React.Dispatch<React.SetStateAction<GateState>>;
};

async function recoverPendingCopy({
  workspaceKey,
  isActive,
  setState,
}: WorkspaceInitialization): Promise<PendingCopyResult> {
  const request = await readPendingGuestCopy(workspaceKey);

  if (!isActive()) return { status: "stop" };
  if (!request) return { status: "continue", request: null };

  setState({ status: "copying", key: workspaceKey, request });

  let result: Awaited<ReturnType<typeof executePendingGuestCopy>>;

  try {
    result = await executePendingGuestCopy(request);
  } catch (error) {
    if (isActive()) {
      console.error("Could not finish copying guest tasks.", error);
      setState({ status: "copy-error", key: workspaceKey, request });
    }
    return { status: "stop" };
  }

  if (!isActive()) return { status: "stop" };

  if (result.status === "conflict") {
    setState({ status: "conflict", key: workspaceKey, request });
    return { status: "stop" };
  }

  return {
    status: "continue",
    request: result.status === "cancelled" ? null : request,
  };
}

async function initializeAccountSync({
  workspaceKey,
  userId,
  signal,
  isActive,
}: WorkspaceInitialization): Promise<void> {
  if (workspaceKey === LIST_KEY) return;
  if (userId === null) throw new Error("Missing account ID");

  const checkpoint = await readSyncCheckpoint(workspaceKey);

  signal.throwIfAborted();
  if (!isActive() || checkpoint !== null) return;

  const client = getSupabaseClient();
  const prepared = await prepareInitialSync(client, userId, signal);

  signal.throwIfAborted();
  if (!isActive()) return;

  const saved = await savePreparedInitialSync(client, prepared, signal);

  signal.throwIfAborted();
  if (!isActive()) return;

  if (saved.status !== "saved") {
    throw new Error(`Initial synchronization stopped: ${saved.status}`);
  }
}

async function finalizePendingCopy(
  request: CopyGuestTasksRequest | null,
  context: WorkspaceInitialization
): Promise<boolean> {
  if (request === null) return true;

  try {
    const result = await finishGuestCopy(request);

    if (result.status !== "copied") {
      throw new Error("Copy was not completed");
    }

    return true;
  } catch (error) {
    if (context.isActive()) {
      console.error("Could not finalize guest task copy.", error);
      context.setState({
        status: "finalization-error",
        key: context.workspaceKey,
        request,
      });
    }

    return false;
  }
}

function readyState(
  previous: GateState,
  workspaceKey: ListKey,
  request: CopyGuestTasksRequest | null
): GateState {
  if (request) {
    return { status: "copied", key: workspaceKey, request };
  }

  if (previous.status === "copied" && previous.key === workspaceKey) {
    return previous;
  }

  return { status: "ready", key: workspaceKey };
}

export function WorkspaceGate({ children }: WorkspaceGateProps) {
  const auth = useAuthSession();
  const selectedKey = useRef<ListKey | null>(null);
  const [state, setState] = useState<GateState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [syncWarning, setSyncWarning] = useState(false);
  const [retryingSync, setRetryingSync] = useState(false);
  const [retryMessage, setRetryMessage] = useState<string | null>(null);
  const retrySync = useRef<(() => Promise<void>) | null>(null);

  const handleCopyAcknowledged = useCallback(
    (request: CopyGuestTasksRequest) => {
      setState((previous) => {
        if (
          previous.status === "copied" &&
          previous.key === request.accountKey &&
          previous.request.operationId === request.operationId
        ) {
          return { status: "ready", key: previous.key };
        }

        return previous;
      });
    },
    []
  );

  const invalidSession =
    auth.status === "ready" &&
    auth.session !== null &&
    !auth.session.user.id.trim();

  let key: ListKey | null = null;

  if (auth.status !== "loading" && !invalidSession) {
    key =
      auth.status === "ready" && auth.session
        ? accountListKey(auth.session.user.id)
        : LIST_KEY;
  }

  const userId =
    auth.status === "ready" ? (auth.session?.user.id ?? null) : null;

  useEffect(() => {
    if (key === null) return;
    setSyncWarning(false);

    const workspaceKey = key;
    const controller = new AbortController();
    let active = true;
    let initializing = false;

    const context: WorkspaceInitialization = {
      workspaceKey,
      userId,
      signal: controller.signal,
      isActive: () => active,
      setState,
    };

    setRetryingSync(false);
    setRetryMessage(null);
    let retrying = false;

    retrySync.current = async () => {
      if (!active || retrying) return;

      if (hasUnsettledWorkspace()) {
        setRetryMessage("Wait for local changes to finish saving.");
        return;
      }

      retrying = true;
      setRetryingSync(true);
      setRetryMessage(null);

      try {
        if (userId === null) throw new Error("Missing account ID");

        const checkpoint = await readSyncCheckpoint(workspaceKey);
        controller.signal.throwIfAborted();

        if (checkpoint !== null) {
          throw new Error(
            "A sync checkpoint already exists; recovery is required"
          );
        }

        const client = getSupabaseClient();
        const prepared = await prepareInitialSync(
          client,
          userId,
          controller.signal
        );
        const result = await savePreparedInitialSync(
          client,
          prepared,
          controller.signal
        );

        controller.signal.throwIfAborted();
        if (result.status !== "saved") {
          throw new Error(`Initial synchronization stopped: ${result.status}`);
        }

        if (active) setSyncWarning(false);
      } catch (error) {
        if (active) {
          console.error("Could not retry initial synchronization.", error);
          setRetryMessage(
            "Could not retry sync. Your local tasks remain available."
          );
        }
      } finally {
        retrying = false;
        if (active) setRetryingSync(false);
      }
    };

    async function initializeAccountSyncWithWarning() {
      try {
        await initializeAccountSync(context);
      } catch (error) {
        if (!active) return;
        if (!(error instanceof InitialSyncRemoteError)) throw error;

        console.error("Could not synchronize tasks.", error);
        setSyncWarning(true);
      }
    }

    async function initialize() {
      if (!active) return;

      if (
        selectedKey.current !== null &&
        selectedKey.current !== workspaceKey
      ) {
        setState({ status: "changed", key: workspaceKey });
        return;
      }

      let copiedRequest: CopyGuestTasksRequest | null = null;

      if (selectedKey.current === null && workspaceKey !== LIST_KEY) {
        const copy = await recoverPendingCopy(context);

        if (copy.status === "stop") return;

        copiedRequest = copy.request;
      }

      if (!active) return;

      initializing = true;
      selectedKey.current = workspaceKey;

      await initializeAccountSyncWithWarning();
      if (!active) return;

      await initializeWorkspace(workspaceKey);
      if (!active) return;

      if (!(await finalizePendingCopy(copiedRequest, context))) return;
      if (!active) return;

      setState((previous) => readyState(previous, workspaceKey, copiedRequest));
    }

    void Promise.resolve()
      .then(initialize)
      .catch((error: unknown) => {
        if (!active) return;

        console.error("Could not initialize task workspace.", error);
        setState({
          status: initializing ? "error" : "startup-error",
          key: workspaceKey,
        });
      });

    return () => {
      active = false;
      retrySync.current = null;
      controller.abort();
    };
  }, [key, attempt, userId]);

  async function cancelCopy(request: CopyGuestTasksRequest) {
    setCancelling(true);
    setCancelError(null);

    try {
      await finishGuestCopy(request, { preserveCopied: true });
      setAttempt((previous) => previous + 1);
    } catch (error) {
      console.error("Could not cancel guest task copy.", error);
      setCancelError(request.operationId);
    } finally {
      setCancelling(false);
    }
  }
  return (
    <GateContent
      auth={auth}
      workspaceKey={key}
      invalidSession={invalidSession}
      state={state}
      syncWarning={syncWarning}
      cancelling={cancelling}
      cancelError={cancelError}
      retryingSync={retryingSync}
      retryMessage={retryMessage}
      onRetrySync={() => {
        if (retrySync.current) void retrySync.current();
      }}
      onCancel={(request) => void cancelCopy(request)}
      onRetry={() => {
        setCancelError(null);
        setAttempt((previous) => previous + 1);
      }}
      renderChildren={children}
      onCopyAcknowledged={handleCopyAcknowledged}
    />
  );
}
