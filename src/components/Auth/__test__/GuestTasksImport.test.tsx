import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import type { Item } from "../../../store/types/useListStore.types";
import { GuestTasksImport } from "../GuestTasksImport";

const { readList } = vi.hoisted(() => ({ readList: vi.fn() }));

vi.mock("../../../store/indexedDbStorage", () => ({ readList }));

const items: Item[] = [
  {
    id: 1,
    text: "First guest task",
    selected: false,
    priority: "medium",
    category: "personal",
    completed: false,
    createdAt: "2026-01-01T00:00:00.000Z",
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
  readList.mockReset();
});

it("does not show the notice when there are no guest tasks", async () => {
  readList.mockResolvedValue(null);

  render(
    <GuestTasksImport
      isCopying={false}
      error={null}
      onCopy={vi.fn()}
      onCancel={vi.fn()}
    />
  );

  await waitFor(() => {
    expect(screen.queryByText("Checking guest tasks...")).not.toBeInTheDocument();
  });

  expect(screen.queryByText("Guest tasks found")).not.toBeInTheDocument();
});

it("reopens the notice and passes the selected IDs and revision", async () => {
  const user = userEvent.setup();
  const onCopy = vi.fn();
  const onCancel = vi.fn();
  readList.mockResolvedValue({ revision: 7, value: { state: { items } } });

  render(
    <GuestTasksImport
      isCopying={false}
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
  await user.click(screen.getByRole("button", { name: "Copy 1 tasks" }));

  expect(onCopy).toHaveBeenCalledWith(7, [2]);

  await user.click(screen.getByRole("button", { name: "Cancel" }));

  expect(onCancel).toHaveBeenCalledOnce();
  expect(trigger).toHaveFocus();
});

it("allows retrying a failed guest list read", async () => {
  const user = userEvent.setup();
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

  try {
    readList
      .mockRejectedValueOnce(new Error("Storage unavailable"))
      .mockResolvedValueOnce({ revision: 1, value: { state: { items } } });

    render(
      <GuestTasksImport
        isCopying={false}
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