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
    taskIdentity: "first-id",
  },
  {
    id: 2,
    text: "Completed task",
    selected: false,
    priority: "low",
    category: "work",
    completed: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    taskIdentity: "second-id",
  },
];

interface HarnessProps {
  readonly isCopying: boolean;
  readonly error: string | null;
  readonly onCancel: () => void;
  readonly onCopy: (ids: number[]) => void;
  readonly copiedIdentities?: readonly string[];
  readonly tasks?: readonly Item[];
}

function Harness({
  isCopying,
  error,
  onCancel,
  onCopy,
  tasks = items,
  copiedIdentities = [],
}: HarnessProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <>
      <button ref={triggerRef} onClick={() => setOpen(true)}>
        Choose tasks
      </button>
      {open && (
        <GuestTasksDialog
          items={tasks}
          triggerRef={triggerRef}
          isCopying={isCopying}
          copiedIdentities={copiedIdentities}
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

it("selects individual or visible tasks independently of the main selection", async () => {
  const user = userEvent.setup();
  const onCopy = vi.fn();

  render(
    <Harness
      isCopying={false}
      error={null}
      onCancel={vi.fn()}
      onCopy={onCopy}
    />
  );

  await user.click(screen.getByRole("button", { name: "Choose tasks" }));

  const search = screen.getByRole("searchbox", { name: "Search guest tasks" });
  const first = screen.getByRole("checkbox", { name: /First task/ });
  const completed = screen.getByRole("checkbox", { name: /Completed task/ });

  expect(search).toHaveFocus();
  expect(first).not.toBeChecked();

  await user.click(completed);
  await user.click(screen.getByRole("button", { name: "Copy 1 task" }));
  expect(onCopy).toHaveBeenLastCalledWith([2], []);

  await user.click(screen.getByRole("button", { name: "Select visible" }));
  expect(first).toBeChecked();
  expect(completed).toBeChecked();

  const copyAll = screen.getByRole("button", { name: "Copy 2 tasks" });
  await user.click(copyAll);
  expect(onCopy).toHaveBeenLastCalledWith([1, 2], []);

  await user.tab();
  expect(search).toHaveFocus();
  await user.tab({ shift: true });
  expect(copyAll).toHaveFocus();

  await user.click(screen.getByRole("button", { name: "Clear visible" }));
  expect(screen.getByRole("button", { name: "Copy 0 tasks" })).toBeDisabled();
  expect(items[0].selected).toBe(true);
});
it("cancels the dialog and restores focus", async () => {
  const user = userEvent.setup();
  const onCancel = vi.fn();

  render(
    <Harness
      isCopying={false}
      error={null}
      onCancel={onCancel}
      onCopy={vi.fn()}
    />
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
    <Harness
      isCopying={false}
      error={null}
      onCancel={onCancel}
      onCopy={onCopy}
    />
  );

  await user.click(screen.getByRole("button", { name: "Choose tasks" }));
  await user.click(screen.getByRole("checkbox", { name: /First task/ }));

  rerender(
    <Harness
      isCopying={true}
      error={null}
      onCancel={onCancel}
      onCopy={onCopy}
    />
  );

  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Copy 1 task" })).toBeDisabled();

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
  await user.click(screen.getByRole("button", { name: "Copy 1 task" }));
  expect(onCopy).toHaveBeenCalledWith([1], []);
});

it("preserves selections while searching and reviewing copied tasks", async () => {
  const user = userEvent.setup();
  const onCopy = vi.fn();

  render(
    <Harness
      isCopying={false}
      error={null}
      onCancel={vi.fn()}
      onCopy={onCopy}
      copiedIdentities={["first-id"]}
    />
  );

  await user.click(screen.getByRole("button", { name: "Choose tasks" }));

  expect(screen.queryByRole("checkbox", { name: /First task/ })).toBeNull();

  await user.click(screen.getByRole("button", { name: "Select visible" }));
  expect(
    screen.getByRole("checkbox", { name: /Completed task/ })
  ).toBeChecked();

  const copiedGroup = screen.getByRole("button", {
    name: /Previously copied/,
  });
  await user.click(copiedGroup);
  await user.click(screen.getByRole("checkbox", { name: /First task/ }));
  await user.click(copiedGroup);

  expect(copiedGroup).toHaveTextContent("1 selected");

  const search = screen.getByRole("searchbox", { name: "Search guest tasks" });
  await user.type(search, "First");

  expect(screen.getByText(/1 selected outside filter/)).toBeVisible();

  await user.clear(search);
  await user.click(copiedGroup);

  expect(screen.getByRole("checkbox", { name: /First task/ })).toBeChecked();
  expect(
    screen.getByRole("checkbox", { name: /Completed task/ })
  ).toBeChecked();

  await user.click(screen.getByRole("button", { name: "Copy 2 tasks" }));
  expect(onCopy).toHaveBeenCalledWith([1, 2], [1]);
});

it("expands a long task without changing its selection", async () => {
  const user = userEvent.setup();
  const longText = `Long task ${"x".repeat(220)}`;

  render(
    <Harness
      tasks={[{ ...items[0], text: longText }, items[1]]}
      isCopying={false}
      error={null}
      onCancel={vi.fn()}
      onCopy={vi.fn()}
    />
  );

  await user.click(screen.getByRole("button", { name: "Choose tasks" }));

  const task = screen.getByRole("checkbox", { name: new RegExp(longText) });
  const expand = screen.getByRole("button", { name: /Show more/ });

  expect(expand).toHaveAttribute("aria-expanded", "false");
  await user.click(task);
  await user.click(expand);

  expect(task).toBeChecked();
  expect(screen.getByRole("button", { name: /Show less/ })).toHaveAttribute(
    "aria-expanded",
    "true"
  );

  await user.click(screen.getByRole("button", { name: /Show less/ }));
  expect(task).toBeChecked();
});
