import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each([
  ["", "public-key", "Missing Supabase URL"],
  ["https://example.supabase.co", "", "Missing Supabase publishable key"],
])(
  "reports missing configuration when the client is requested",
  async (url, key, message) => {
    vi.stubEnv("VITE_SUPABASE_URL", url);
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", key);

    const { getSupabaseClient } = await import("../utils/supabase");

    expect(() => getSupabaseClient()).toThrow(message);
  }
);
