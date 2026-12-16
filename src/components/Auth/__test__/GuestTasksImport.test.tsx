import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import type { Item } from "../../../store/types/useListStore.types";
import { GuestTasksImport } from "../GuestTasksImport";

const { loadGuestTasksWithIdentities, readGuestCopyHistory } = vi.hoisted(
  () => ({
    loadGuestTasksWithIdentities: vi.fn(),
    readGuestCopyHistory: vi.fn(),
  })
);

vi.mock("../../../store/indexedDbStorage", () => ({
  accountListKey: (id: string) => `account:${id}`,
}));

vi.mock("../../../store/guestTaskCopyStorage", () => ({
  readGuestCopyHistory,
}));

vi.mock("../../../store/guestTaskIdentities", () => ({
  loadGuestTasksWithIdentities,
}));

const items: Item[] = [
  {
    id: 1,
    text: "First guest task",
    selected: false,
    priority: "medium",
    category: "personal",
    completed: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    taskIdentity: "first-id",
  },
  {
    id: 2,
    text: "Second guest task",
    selected: false,
    priority: "medium",
    category: "personal",
    completed: false,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
];

beforeEach(() => {
  loadGuestTasksWithIdentities.mockReset();
  readGuestCopyHistory.mockReset().mockResolvedValue([]);
});

it("does not show the notice when there are no guest tasks", async () => {
  loadGuestTasksWithIdentities.mockResolvedValue(null);

  render(
    <GuestTasksImport
      isCopying={false}
      userId="user-1"
      error={null}
      onCopy={vi.fn()}
      onCancel={vi.fn()}
    />
  );

  await waitFor(() => {
    expect(
      screen.queryByText("Checking guest tasks...")
    ).not.toBeInTheDocument();
  });

  expect(screen.queryByText("Guest tasks found")).not.toBeInTheDocument();
});

it("reopens the notice and passes the selected IDs and revision", async () => {
  const user = userEvent.setup();
  const onCopy = vi.fn();
  const onCancel = vi.fn();
  loadGuestTasksWithIdentities.mockResolvedValue({
    revision: 7,
    value: { state: { items } },
  });

  render(
    <GuestTasksImport
      isCopying={false}
      userId="user-1"
      error={null}
      onCopy={onCopy}
      onCancel={onCancel}
    />
  );

  await user.click(await screen.findByRole("button", { name: "Not now" }));
  await user.click(screen.getByRole("button", { name: "Show guest tasks" }));

  const trigger = screen.getByRole("button", { name: "Choose tasks" });
  await user.click(trigger);
  await user.click(screen.getByRole("checkbox", { name: /Second guest task/ }));
  await user.click(screen.getByRole("button", { name: "Copy 1 task" }));

  expect(onCopy).toHaveBeenCalledWith(7, [2], []);

  await user.click(screen.getByRole("button", { name: "Cancel" }));

  expect(onCancel).toHaveBeenCalledOnce();
  expect(trigger).toHaveFocus();
});

it("allows retrying a failed guest list read", async () => {
  const user = userEvent.setup();
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

  try {
    loadGuestTasksWithIdentities
      .mockRejectedValueOnce(new Error("Storage unavailable"))
      .mockResolvedValueOnce({ revision: 1, value: { state: { items } } });

    render(
      <GuestTasksImport
        isCopying={false}
        userId="user-1"
        error={null}
        onCopy={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load guest tasks"
    );

    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("Guest tasks found")).toBeVisible();
  } finally {
    consoleError.mockRestore();
  }
});

it("shows which guest task was copied to the current account", async () => {
  const user = userEvent.setup();

  loadGuestTasksWithIdentities.mockResolvedValue({
    revision: 7,
    value: { state: { items } },
  });
  readGuestCopyHistory.mockResolvedValue(["first-id"]);

  render(
    <GuestTasksImport
      userId="user-1"
      isCopying={false}
      error={null}
      onCopy={vi.fn()}
      onCancel={vi.fn()}
    />
  );

  await user.click(await screen.findByRole("button", { name: "Choose tasks" }));

  expect(readGuestCopyHistory).toHaveBeenCalledWith("account:user-1");
  expect(
    screen.queryByRole("checkbox", { name: /First guest task/ })
  ).not.toBeInTheDocument();

  const copiedGroup = screen.getByRole("button", {
    name: /^Previously copied/,
  });
  expect(copiedGroup).toHaveAttribute("aria-expanded", "false");

  await user.click(copiedGroup);

  const copiedTask = screen.getByRole("checkbox", {
    name: /First guest task/,
  });
  expect(copiedTask).toBeEnabled();
  expect(copiedTask).not.toBeChecked();
  expect(
    screen.getByText("Copying these tasks again creates new copies.")
  ).toBeVisible();
});

it("allows retrying a failed copy history read", async () => {
  const user = userEvent.setup();
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

  try {
    loadGuestTasksWithIdentities.mockResolvedValue({
      revision: 7,
      value: { state: { items } },
    });
    readGuestCopyHistory
      .mockRejectedValueOnce(new Error("Storage unavailable"))
      .mockResolvedValueOnce(["first-id"]);

    render(
      <GuestTasksImport
        userId="user-1"
        isCopying={false}
        error={null}
        onCopy={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load guest tasks or copy history"
    );

    await user.click(screen.getByRole("button", { name: "Retry" }));
    await user.click(
      await screen.findByRole("button", { name: "Choose tasks" })
    );

    await user.click(
      screen.getByRole("button", { name: /^Previously copied/ })
    );

    const copiedTask = screen.getByRole("checkbox", {
      name: /First guest task/,
    });
    expect(copiedTask).toBeEnabled();
    expect(copiedTask).not.toBeChecked();
    expect(
      screen.getByText("Copying these tasks again creates new copies.")
    ).toBeVisible();
  } finally {
    consoleError.mockRestore();
  }
});
