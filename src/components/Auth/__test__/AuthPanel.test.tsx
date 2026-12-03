import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { AuthPanel } from "../AuthPanel";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";

import { useAuthSession } from "../../../hooks/useAuthSession";

const { onAuthStateChange, unsubscribe, signOut } = vi.hoisted(() => ({
  onAuthStateChange: vi.fn(),
  unsubscribe: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("../../../utils/supabase", () => ({
  getSupabaseClient: () => ({ auth: { onAuthStateChange, signOut } }),
}));

function TestAuthPanel() {
  const auth = useAuthSession();
  return <AuthPanel {...auth} />;
}
it("shows guest mode when there is no session", async () => {
  onAuthStateChange.mockImplementationOnce(
    (callback: (event: AuthChangeEvent, session: Session | null) => void) => {
      callback("INITIAL_SESSION", null);
      return { data: { subscription: { unsubscribe } } };
    }
  );
  const { unmount } = render(<TestAuthPanel />);

  expect(screen.getByText("Tasks are stored on this device.")).toBeVisible();
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Create account" })).toBeVisible();

  expect(await screen.findByRole("button", { name: "Sign in" })).toBeVisible();

  unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("moves focus into the form and returns it on cancel", async () => {
  const user = userEvent.setup();

  onAuthStateChange.mockImplementationOnce(
    (callback: (event: AuthChangeEvent, session: Session | null) => void) => {
      callback("INITIAL_SESSION", null);
      return { data: { subscription: { unsubscribe } } };
    }
  );

  render(<TestAuthPanel />);

  await user.click(await screen.findByRole("button", { name: "Sign in" }));
  expect(screen.getByLabelText("Email")).toHaveFocus();

  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("button", { name: "Sign in" })).toHaveFocus();
});

it("returns to guest mode after signing out", async () => {
  const user = userEvent.setup();

  const session: Session = {
    access_token: "test-token",
    refresh_token: "test-refresh-token",
    expires_in: 3600,
    token_type: "bearer",
    user: {
      id: "user-1",
      email: "user@example.com",
      aud: "authenticated",
      app_metadata: {},
      user_metadata: {},
      created_at: "2026-01-01T00:00:00.000Z",
    },
  };

  onAuthStateChange.mockImplementationOnce(
    (callback: (event: AuthChangeEvent, session: Session | null) => void) => {
      callback("INITIAL_SESSION", session);

      signOut.mockImplementationOnce(() => {
        callback("SIGNED_OUT", null);
        return Promise.resolve({ error: null });
      });

      return { data: { subscription: { unsubscribe } } };
    }
  );

  render(<TestAuthPanel />);

  expect(
    await screen.findByText("Signed in as user@example.com")
  ).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Sign out" }));

  expect(signOut).toHaveBeenCalledWith({ scope: "local" });
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeVisible();
});
