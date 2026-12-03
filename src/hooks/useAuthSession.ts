import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { getSupabaseClient } from "../utils/supabase";

export type AuthStatus = "loading" | "ready" | "error";

export function useAuthSession() {
  const [session, setSession] = useState<Session | null>(null);
  const [status, setStatus] = useState<AuthStatus>("loading");

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;

    void Promise.resolve()
      .then(() => {
        if (!active) return;

        const { data } = getSupabaseClient().auth.onAuthStateChange(
          (_event, currentSession) => {
            if (!active) return;
            setSession(currentSession);
            setStatus("ready");
          }
        );

        unsubscribe = () => data.subscription.unsubscribe();
      })
      .catch(() => {
        console.error("Could not initialize authentication.");
        if (active) setStatus("error");
      });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  return { session, status };
}
