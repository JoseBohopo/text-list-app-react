import { useRef, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { Item } from "../../../store/types/useListStore.types";
import { GuestTasksDialog } from "../GuestTasksDialog";

const items: Item[] = [
  {
    id: 1,
    text: "First task",
    selected: true,
    priority: "medium",
    category: "personal",
    completed: false,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: 2,
    text: "Completed task",
    selected: false,
    priority: "low",
    category: "work",
    completed: true,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
];

interface HarnessProps {
  readonly isCopying: boolean;
  readonly error: string | null;
  readonly onCancel: () => void;
  readonly onCopy: (ids: number[]) => void;
}

function Harness({ isCopying, error, onCancel, onCopy }: HarnessProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <>
      <button ref={triggerRef} onClick={() => setOpen(true)}>
        Choose tasks
      </button>
      {open && (
        <GuestTasksDialog
          items={items}
          triggerRef={triggerRef}
          isCopying={isCopying}
          error={error}
          onCancel={() => {
            onCancel();
            setOpen(false);
          }}
          onCopy={onCopy}
        />
      )}
    </>
  );
}

it("selects individual or all tasks independently of the main selection", async () => {
  const user = userEvent.setup();
  const onCopy = vi.fn();

  render(
    <Harness isCopying={false} error={null} onCancel={vi.fn()} onCopy={onCopy} />
  );

  await user.click(screen.getByRole("button", { name: "Choose tasks" }));

  const selectAll = screen.getByRole("checkbox", { name: "Select all" });
  const first = screen.getByRole("checkbox", { name: /First task/ });
  const completed = screen.getByRole("checkbox", { name: /Completed task/ });

  expect(selectAll).toHaveFocus();
  expect(first).not.toBeChecked();

  await user.click(completed);
  expect(selectAll).toBePartiallyChecked();

  await user.click(screen.getByRole("button", { name: "Copy 1 tasks" }));
  expect(onCopy).toHaveBeenLastCalledWith([2]);

  await user.click(selectAll);
  expect(first).toBeChecked();
  expect(completed).toBeChecked();

  const copyAll = screen.getByRole("button", { name: "Copy 2 tasks" });
  await user.click(copyAll);
  expect(onCopy).toHaveBeenLastCalledWith([1, 2]);

  await user.tab();
  expect(selectAll).toHaveFocus();
  await user.tab({ shift: true });
  expect(copyAll).toHaveFocus();

  await user.click(selectAll);
  expect(screen.getByRole("button", { name: "Copy 0 tasks" })).toBeDisabled();
  expect(items[0].selected).toBe(true);
});

it("cancels the dialog and restores focus", async () => {
  const user = userEvent.setup();
  const onCancel = vi.fn();

  render(
    <Harness isCopying={false} error={null} onCancel={onCancel} onCopy={vi.fn()} />
  );

  const trigger = screen.getByRole("button", { name: "Choose tasks" });
  await user.click(trigger);

  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true })
  );

  expect(onCancel).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});

it("prevents cancellation during copying and preserves selection after an error", async () => {
  const user = userEvent.setup();
  const onCancel = vi.fn();
  const onCopy = vi.fn();

  const { rerender } = render(
    <Harness isCopying={false} error={null} onCancel={onCancel} onCopy={onCopy} />
  );

  await user.click(screen.getByRole("button", { name: "Choose tasks" }));
  await user.click(screen.getByRole("checkbox", { name: /First task/ }));

  rerender(
    <Harness isCopying={true} error={null} onCancel={onCancel} onCopy={onCopy} />
  );

  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Copy 1 tasks" })).toBeDisabled();

  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true })
  );
  expect(onCancel).not.toHaveBeenCalled();

  rerender(
    <Harness
      isCopying={false}
      error="Could not copy tasks."
      onCancel={onCancel}
      onCopy={onCopy}
    />
  );

  expect(screen.getByRole("alert")).toHaveTextContent("Could not copy tasks.");
  await user.click(screen.getByRole("button", { name: "Copy 1 tasks" }));
  expect(onCopy).toHaveBeenCalledWith([1]);
});