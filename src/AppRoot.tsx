import App from "./App";
import { GuestTasksCopy } from "./components/Auth/GuestTasksCopy";
import { AuthPanel } from "./components/Auth/AuthPanel";
import { WorkspaceGate } from "./components/Auth/WorkspaceGate";

export default function AppRoot() {
  return (
    <WorkspaceGate>
      {(auth) => (
        <App
          account={
            <>
              <AuthPanel {...auth} />
              {auth.status === "ready" && auth.session && (
                <GuestTasksCopy
                  key={auth.session.user.id}
                  userId={auth.session.user.id}
                  onReload={() => window.location.reload()}
                />
              )}
            </>
          }
        />
      )}
    </WorkspaceGate>
  );
}
