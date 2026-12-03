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
  readonly children: (auth: Auth) => ReactNode;
}

interface GateContentProps {
  readonly auth: Auth;
  readonly workspaceKey: ListKey | null;
  readonly invalidSession: boolean;
  readonly state: GateState;
  readonly cancelling: boolean;
  readonly cancelError: string | null;
  readonly onCancel: (request: CopyGuestTasksRequest) => void;
  readonly onRetry: () => void;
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
          {renderChildren(auth)}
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

export function WorkspaceGate({ children }: WorkspaceGateProps) {
  const auth = useAuthSession();
  const selectedKey = useRef<ListKey | null>(null);
  const [state, setState] = useState<GateState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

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

  useEffect(() => {
    if (key === null) return;

    const workspaceKey = key;
    let active = true;
    let initializing = false;

    async function processPendingCopy(): Promise<
      | { status: "stop" }
      | { status: "continue"; request: CopyGuestTasksRequest | null }
    > {
      const request = await readPendingGuestCopy(workspaceKey);

      if (!active) return { status: "stop" };
      if (!request) return { status: "continue", request: null };

      setState({ status: "copying", key: workspaceKey, request });

      let result: Awaited<ReturnType<typeof executePendingGuestCopy>>;

      try {
        result = await executePendingGuestCopy(request);
      } catch (error) {
        if (active) {
          console.error("Could not finish copying guest tasks.", error);
          setState({ status: "copy-error", key: workspaceKey, request });
        }
        return { status: "stop" };
      }

      if (!active) return { status: "stop" };

      if (result.status === "conflict") {
        setState({ status: "conflict", key: workspaceKey, request });
        return { status: "stop" };
      }

      return {
        status: "continue",
        request: result.status === "cancelled" ? null : request,
      };
    }

    void Promise.resolve()
      .then(async () => {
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
          const copy = await processPendingCopy();

          if (copy.status === "stop") return;

          copiedRequest = copy.request;
        }

        if (!active) return;

        initializing = true;
        selectedKey.current = workspaceKey;
        await initializeWorkspace(workspaceKey);

        if (!active) return;

        if (copiedRequest) {
          try {
            const result = await finishGuestCopy(copiedRequest);

            if (result.status !== "copied") {
              throw new Error("Copy was not completed");
            }
          } catch (error) {
            if (active) {
              console.error("Could not finalize guest task copy.", error);
              setState({
                status: "finalization-error",
                key: workspaceKey,
                request: copiedRequest,
              });
            }
            return;
          }

          if (!active) return;
        }

        setState((previous) => {
          if (copiedRequest) {
            return {
              status: "copied",
              key: workspaceKey,
              request: copiedRequest,
            };
          }

          if (previous.status === "copied" && previous.key === workspaceKey) {
            return previous;
          }

          return { status: "ready", key: workspaceKey };
        });
      })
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
    };
  }, [key, attempt]);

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
      cancelling={cancelling}
      cancelError={cancelError}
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
