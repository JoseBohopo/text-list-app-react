import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | undefined;

export function getSupabaseClient(): SupabaseClient {
  if (client) return client;

  const url: unknown = import.meta.env.VITE_SUPABASE_URL;
  const key: unknown = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

  if (typeof url !== "string" || !url.trim()) {
    throw new Error("Missing Supabase URL");
  }

  if (typeof key !== "string" || !key.trim()) {
    throw new Error("Missing Supabase publishable key");
  }

  client = createClient(url.trim(), key.trim());
  return client;
}
