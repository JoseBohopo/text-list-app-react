import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { WorkspaceTransition } from "../WorkspaceTransition";

it("prevents continuing while writes are pending", async () => {
  const user = userEvent.setup();
  const canContinue = vi.fn();
  const onContinue = vi.fn();

  render(
    <WorkspaceTransition
      status="ok"
      pendingWrites={1}
      items={[]}
      canContinue={canContinue}
      onContinue={onContinue}
      canDiscard={vi.fn()}
    />
  );

  const button = screen.getByRole("button", { name: "Continue" });
  expect(button).toBeDisabled();

  await user.click(button);
  expect(canContinue).not.toHaveBeenCalled();
  expect(onContinue).not.toHaveBeenCalled();
});

it("checks for unresolved work before continuing", async () => {
  const user = userEvent.setup();
  const canContinue = vi
    .fn()
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  const onContinue = vi.fn();

  render(
    <WorkspaceTransition
      status="ok"
      pendingWrites={0}
      items={[]}
      canContinue={canContinue}
      onContinue={onContinue}
      canDiscard={vi.fn()}
    />
  );

  const button = screen.getByRole("button", { name: "Continue" });

  await user.click(button);
  expect(
    screen.getByText("Tasks are still synchronizing. Please try again.")
  ).toBeVisible();
  expect(onContinue).not.toHaveBeenCalled();

  await user.click(button);
  expect(onContinue).toHaveBeenCalledOnce();
});

it.each(["read-error", "write-error", "conflict", "sync-error"] as const)(
  "shows recovery instead of continuing on %s",
  (status) => {
    render(
      <WorkspaceTransition
        status={status}
        pendingWrites={0}
        items={[]}
        canContinue={vi.fn()}
        onContinue={vi.fn()}
        canDiscard={vi.fn()}
      />
    );

    expect(
      screen.getByRole("textbox", { name: "Tasks currently in this tab:" })
    ).toHaveValue("[]");
    expect(
      screen.queryByRole("button", { name: "Continue" })
    ).not.toBeInTheDocument();
  }
);

it("requires confirmation before discarding changes", async () => {
  const user = userEvent.setup();
  const confirm = vi
    .spyOn(window, "confirm")
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  const onContinue = vi.fn();

  try {
    render(
      <WorkspaceTransition
        status="write-error"
        pendingWrites={0}
        items={[]}
        canContinue={vi.fn()}
        canDiscard={() => true}
        onContinue={onContinue}
      />
    );

    const button = screen.getByRole("button", {
      name: "Discard unsaved changes and reload",
    });

    await user.click(button);
    expect(onContinue).not.toHaveBeenCalled();

    await user.click(button);
    expect(onContinue).toHaveBeenCalledOnce();
  } finally {
    confirm.mockRestore();
  }
});

it("does not discard while writes are pending", async () => {
  const user = userEvent.setup();
  const confirm = vi.spyOn(window, "confirm");
  const onContinue = vi.fn();

  try {
    const { rerender } = render(
      <WorkspaceTransition
        status="write-error"
        pendingWrites={1}
        items={[]}
        canContinue={vi.fn()}
        canDiscard={() => false}
        onContinue={onContinue}
      />
    );

    const button = screen.getByRole("button", {
      name: "Discard unsaved changes and reload",
    });

    expect(button).toBeDisabled();

    rerender(
      <WorkspaceTransition
        status="write-error"
        pendingWrites={0}
        items={[]}
        canContinue={vi.fn()}
        canDiscard={() => false}
        onContinue={onContinue}
      />
    );

    await user.click(button);
    expect(confirm).not.toHaveBeenCalled();
    expect(onContinue).not.toHaveBeenCalled();
    expect(
      screen.getByText("Saving is still in progress. Please try again.")
    ).toBeVisible();
  } finally {
    confirm.mockRestore();
  }
});

it("rechecks pending writes after confirmation", async () => {
  const user = userEvent.setup();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const canDiscard = vi
    .fn()
    .mockReturnValueOnce(true)
    .mockReturnValueOnce(false);
  const onContinue = vi.fn();

  try {
    render(
      <WorkspaceTransition
        status="write-error"
        pendingWrites={0}
        items={[]}
        canContinue={vi.fn()}
        canDiscard={canDiscard}
        onContinue={onContinue}
      />
    );

    await user.click(
      screen.getByRole("button", {
        name: "Discard unsaved changes and reload",
      })
    );

    expect(confirm).toHaveBeenCalledOnce();
    expect(onContinue).not.toHaveBeenCalled();
    expect(
      screen.getByText("Saving is still in progress. Please try again.")
    ).toBeVisible();
  } finally {
    confirm.mockRestore();
  }
});
