import { useLayoutEffect, useRef, useState } from "react";
import { getSupabaseClient } from "../../utils/supabase";
import type { Session } from "@supabase/supabase-js";
import type { AuthStatus } from "../../hooks/useAuthSession";
import { Button } from "../ui/Button/Button";
import { AuthForm } from "./AuthForm";

import styles from "./AuthPanel.module.css";

interface AuthPanelProps {
  readonly session: Session | null;
  readonly status: AuthStatus;
}

export function AuthPanel({ session, status }: AuthPanelProps) {
  const [mode, setMode] = useState<"signIn" | "signUp" | null>(null);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [isSigningOut, setIsSigningOut] = useState(false);

  const signInRef = useRef<HTMLButtonElement>(null);
  const signUpRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<"signIn" | "signUp" | null>(null);

  useLayoutEffect(() => {
    if (mode !== null || !restoreFocus.current) return;

    const target = restoreFocus.current;
    restoreFocus.current = null;

    if (target === "signIn") signInRef.current?.focus();
    else signUpRef.current?.focus();
  }, [mode]);

  async function handleSignOut() {
    setSignOutError(null);
    setIsSigningOut(true);

    try {
      const { error } = await getSupabaseClient().auth.signOut({
        scope: "local",
      });

      if (error) {
        setSignOutError("Could not sign out. Please try again.");
      }
    } catch {
      console.error("Sign-out request failed.");
      setSignOutError("Could not sign out. Please try again.");
    } finally {
      setIsSigningOut(false);
    }
  }

  return (
    <section className={styles.account} aria-label="Account">
      <p>Tasks are stored on this device.</p>

      {status === "loading" && <p>Checking account…</p>}

      {status === "error" && (
        <output>
          Account access is unavailable. You can continue using local tasks.
        </output>
      )}

      {status === "ready" && session && (
        <>
          <p>Signed in as {session.user.email ?? "account"}</p>
          {signOutError && <p role="alert">{signOutError}</p>}
          <Button
            type="button"
            disabled={isSigningOut}
            variant="secondary"
            className={styles.signOut}
            onClick={() => {
              void handleSignOut();
            }}
          >
            Sign out
          </Button>
        </>
      )}

      {status === "ready" && !session && mode && (
        <AuthForm
          mode={mode}
          onSignedIn={() => setMode(null)}
          onCancel={() => {
            restoreFocus.current = mode;
            setMode(null);
          }}
        />
      )}

      {status === "ready" && !session && !mode && (
        <div className={styles.actions}>
          <Button
            ref={signInRef}
            variant="secondary"
            type="button"
            onClick={() => setMode("signIn")}
          >
            Sign in
          </Button>
          <Button
            ref={signUpRef}
            variant="secondary"
            type="button"
            onClick={() => setMode("signUp")}
          >
            Create account
          </Button>
        </div>
      )}
    </section>
  );
}
