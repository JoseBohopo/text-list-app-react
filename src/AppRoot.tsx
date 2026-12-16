import { useEffect, useRef, useState } from "react";
import App, { AccountSyncStatus } from "./App";
import { GuestTasksCopy } from "./components/Auth/GuestTasksCopy";
import { AuthPanel } from "./components/Auth/AuthPanel";
import { WorkspaceGate } from "./components/Auth/WorkspaceGate";
import type { useAuthSession } from "./hooks/useAuthSession";
import {
  startAccountSynchronization,
  type AccountSyncState,
} from "./store/accountSyncController";

type Auth = ReturnType<typeof useAuthSession>;

function AccountWorkspace({
  auth,
  syncEnabled,
}: {
  readonly auth: Auth;
  readonly syncEnabled: boolean;
}) {
  const [syncState, setSyncState] = useState<AccountSyncState>("pending");
  const syncRef = useRef<ReturnType<typeof startAccountSynchronization> | null>(
    null
  );

  const userId =
    auth.status === "ready" ? (auth.session?.user.id ?? null) : null;

  useEffect(() => {
    if (!syncEnabled || userId === null) return;

    const sync = startAccountSynchronization(userId, setSyncState);
    syncRef.current = sync;

    return () => {
      sync.stop();
      syncRef.current = null;
    };
  }, [syncEnabled, userId]);

  return (
    <App
      account={
        <>
          <AuthPanel {...auth}>
            <AccountSyncStatus
              sync={
                syncEnabled && userId !== null
                  ? {
                      state: syncState,
                      retry: () => syncRef.current?.retry(),
                    }
                  : undefined
              }
            />
          </AuthPanel>
          {auth.status === "ready" && auth.session && (
            <GuestTasksCopy
              key={`guest-${auth.session.user.id}`}
              userId={auth.session.user.id}
              onReload={() => window.location.reload()}
            />
          )}
        </>
      }
    />
  );
}

export default function AppRoot() {
  return (
    <WorkspaceGate>
      {(auth, syncEnabled) => (
        <AccountWorkspace auth={auth} syncEnabled={syncEnabled} />
      )}
    </WorkspaceGate>
  );
}
