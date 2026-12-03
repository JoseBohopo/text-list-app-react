import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { Item } from "../../../store/types/useListStore.types";
import { GuestTasksNotice } from "../GuestTasksNotice";

const items: Item[] = [
  {
    id: 1,
    text: "Pending task",
    selected: false,
    priority: "medium",
    category: "personal",
    completed: false,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: 2,
    text: "Completed task",
    selected: false,
    priority: "medium",
    category: "personal",
    completed: true,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
];

it("does not show the notice when there are no guest tasks", () => {
  render(<GuestTasksNotice items={[]} onChoose={vi.fn()} onNotNow={vi.fn()} />);

  expect(
    screen.queryByRole("heading", { name: "Guest tasks found" })
  ).not.toBeInTheDocument();
});

it("counts all tasks and offers both actions", async () => {
  const user = userEvent.setup();
  const onChoose = vi.fn();
  const onNotNow = vi.fn();

  render(
    <GuestTasksNotice items={items} onChoose={onChoose} onNotNow={onNotNow} />
  );

  expect(screen.getByText(/2 tasks found in guest mode/)).toBeVisible();

  const chooseButton = screen.getByRole("button", { name: "Choose tasks" });
  await user.click(chooseButton);
  await user.click(screen.getByRole("button", { name: "Not now" }));

  expect(onChoose).toHaveBeenCalledOnce();
  expect(onChoose).toHaveBeenCalledWith(chooseButton);
  expect(onNotNow).toHaveBeenCalledOnce();
});
