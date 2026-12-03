import { useLayoutEffect, useRef, useState, type SubmitEvent } from "react";
import { getSupabaseClient } from "../../utils/supabase";
import { Button } from "../ui/Button/Button";

import styles from "./AuthPanel.module.css";

interface Props {
  readonly mode: "signIn" | "signUp";
  readonly onSignedIn: () => void;
  readonly onCancel: () => void;
}

export function AuthForm({ mode, onSignedIn, onCancel }: Props) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const emailRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    emailRef.current?.focus();
  }, []);

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;

    setError(null);
    setMessage(null);
    setIsSubmitting(true);

    let signedIn = false;

    try {
      const auth = getSupabaseClient().auth;
      const credentials = { email: email.trim(), password };

      if (mode === "signUp") {
        const { data, error: authError } = await auth.signUp(credentials);

        if (authError) {
          setError("Could not create the account. Please try again.");
        } else if (data.session) {
          signedIn = true;
        } else {
          setMessage(
            "If registration is possible, check your email for a confirmation link."
          );
        }
      } else {
        const { data, error: authError } =
          await auth.signInWithPassword(credentials);

        if (authError || !data.session) {
          setError("Could not sign in. Check your email and password.");
        } else {
          signedIn = true;
        }
      }
    } catch {
      console.error(
        "Authentication request failed. Check connectivity and configuration."
      );
      setError("Could not reach the authentication service. Please try again.");
    } finally {
      setIsSubmitting(false);
    }

    if (signedIn) {
      setPassword("");
      onSignedIn();
    }
  }

  return (
    <form
      className={styles.form}
      onSubmit={(event) => {
        void handleSubmit(event).catch(() => {
          console.error("Unexpected error handling authentication.");
          setError("An unexpected error occurred. Please reload the page.");
        });
      }}
      aria-busy={isSubmitting}
    >
      <h2>{mode === "signUp" ? "Create account" : "Sign in"}</h2>

      <label htmlFor="auth-email">Email</label>
      <input
        ref={emailRef}
        id="auth-email"
        type="email"
        autoComplete="email"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        required
      />

      <label htmlFor="auth-password">Password</label>
      <input
        id="auth-password"
        type="password"
        autoComplete={mode === "signUp" ? "new-password" : "current-password"}
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        required
      />

      {error && <p role="alert">{error}</p>}
      {message && <output>{message}</output>}

      <div className={styles.actions}>
        <Button type="submit" disabled={isSubmitting}>
          {mode === "signUp" ? "Create account" : "Sign in"}
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={isSubmitting}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
