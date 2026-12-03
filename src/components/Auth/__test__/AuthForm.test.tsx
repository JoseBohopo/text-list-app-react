import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { AuthForm } from "../AuthForm";

const { signUp, signInWithPassword } = vi.hoisted(() => ({
  signUp: vi.fn(),
  signInWithPassword: vi.fn(),
}));

vi.mock("../../../utils/supabase", () => ({
  getSupabaseClient: () => ({ auth: { signUp, signInWithPassword } }),
}));

it("asks the user to confirm their email after registration", async () => {
  const user = userEvent.setup();
  const onSignedIn = vi.fn();

  signUp.mockResolvedValueOnce({
    data: { session: null },
    error: null,
  });

  render(<AuthForm mode="signUp" onSignedIn={onSignedIn} onCancel={vi.fn()} />);

  await user.type(screen.getByLabelText("Email"), "user@example.com");
  await user.type(screen.getByLabelText("Password"), "password123");
  await user.click(screen.getByRole("button", { name: "Create account" }));

  expect(signUp).toHaveBeenCalledWith({
    email: "user@example.com",
    password: "password123",
  });
  expect(await screen.findByRole("status")).toHaveTextContent(
    "check your email"
  );
  expect(onSignedIn).not.toHaveBeenCalled();
});

it("signs in with a valid session", async () => {
  const user = userEvent.setup();
  const onSignedIn = vi.fn();

  signInWithPassword.mockResolvedValueOnce({
    data: { session: { user: { id: "user-1" } } },
    error: null,
  });

  render(<AuthForm mode="signIn" onSignedIn={onSignedIn} onCancel={vi.fn()} />);

  await user.type(screen.getByLabelText("Email"), "user@example.com");
  await user.type(screen.getByLabelText("Password"), "password123");
  await user.click(screen.getByRole("button", { name: "Sign in" }));

  expect(signInWithPassword).toHaveBeenCalledWith({
    email: "user@example.com",
    password: "password123",
  });
  expect(onSignedIn).toHaveBeenCalledOnce();
});

it("shows an error when sign-in fails", async () => {
  const user = userEvent.setup();
  const onSignedIn = vi.fn();

  signInWithPassword.mockResolvedValueOnce({
    data: { session: null },
    error: { message: "Invalid credentials" },
  });

  render(<AuthForm mode="signIn" onSignedIn={onSignedIn} onCancel={vi.fn()} />);

  await user.type(screen.getByLabelText("Email"), "user@example.com");
  await user.type(screen.getByLabelText("Password"), "wrong-password");
  await user.click(screen.getByRole("button", { name: "Sign in" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not sign in"
  );
  expect(onSignedIn).not.toHaveBeenCalled();
});
