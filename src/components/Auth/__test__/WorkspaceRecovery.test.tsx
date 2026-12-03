import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { Item } from "../../../store/types/useListStore.types";
import { WorkspaceRecovery } from "../WorkspaceRecovery";

it("provides the complete task list for recovery", () => {
  const items: Item[] = [
    {
      id: 1,
      text: "Pending task",
      selected: false,
      priority: "high",
      category: "work",
      completed: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: 2,
      text: "Completed task",
      selected: false,
      priority: "low",
      category: "personal",
      completed: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-02T00:00:00.000Z",
    },
  ];

  render(<WorkspaceRecovery items={items} />);

  expect(
    screen.getByRole("textbox", { name: "Tasks currently in this tab:" })
  ).toHaveValue(JSON.stringify(items, null, 2));
});
