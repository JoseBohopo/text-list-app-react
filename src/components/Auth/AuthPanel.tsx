import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getSupabaseClient } from "../../utils/supabase";
import type { Session } from "@supabase/supabase-js";
import type { AuthStatus } from "../../hooks/useAuthSession";
import { Button } from "../ui/Button/Button";
import { AuthForm } from "./AuthForm";

import styles from "./AuthPanel.module.css";

interface AuthPanelProps {
  readonly session: Session | null;
  readonly status: AuthStatus;
  readonly children?: ReactNode;
}

export function AuthPanel({ session, status, children }: AuthPanelProps) {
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
      <div className={styles.summary}>
        <p className={styles.identity}>
          {session
            ? `Signed in as ${session.user.email ?? "account"}`
            : "Tasks are stored on this device."}
        </p>

        {status === "ready" && session && (
          <Button
            type="button"
            variant="ghost"
            disabled={isSigningOut}
            onClick={() => {
              void handleSignOut();
            }}
          >
            Sign out
          </Button>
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
      </div>

      {status === "loading" && <p className={styles.hint}>Checking account…</p>}

      {status === "error" && (
        <output className={styles.notice}>
          Account access is unavailable. Your tasks are safe on this device.
          Reload the page to try again.
        </output>
      )}

      {signOutError && (
        <p className={styles.notice} role="alert">
          {signOutError}
        </p>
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

      {children}
    </section>
  );
}
