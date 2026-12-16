import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import App, { AccountSyncStatus } from "../App";
import { useListStore } from "../store/useListStore";
import { usePersistenceStatus } from "../store/usePersistenceStatus";

import { AuthPanel } from "../components/Auth/AuthPanel";

import { IDBFactory } from "fake-indexeddb";
import { readList } from "../store/indexedDbStorage";

it("shows a warning when tasks cannot be saved and hides it after recovery", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());

  try {
    await useListStore.persist.rehydrate();
    expect(usePersistenceStatus.getState().status).toBe("ok");

    useListStore.getState().reset();

    await vi.waitFor(() => {
      expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
    });

    const { unmount } = render(<App />);
    const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });

    try {
      act(() => {
        useListStore.getState().addItem("First task");
      });

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Your changes could not be saved"
      );
      expect(screen.getByText("First task")).toBeInTheDocument();
      expect(open).toHaveBeenCalledOnce();

      open.mockRestore();

      act(() => {
        useListStore.getState().addItem("Second task");
      });

      await vi.waitFor(() => {
        expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
        expect(usePersistenceStatus.getState().status).toBe("ok");
      });

      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getByText("First task")).toBeInTheDocument();
      expect(screen.getByText("Second task")).toBeInTheDocument();

      expect(await readList()).toMatchObject({
        value: {
          state: {
            items: [{ text: "First task" }, { text: "Second task" }],
          },
        },
      });
    } finally {
      open.mockRestore();
      unmount();
      useListStore.getState().reset();

      await vi.waitFor(() => {
        expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
      });
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it("explains that saving is disabled after a read error", () => {
  const { unmount } = render(<App />);

  try {
    act(() => {
      usePersistenceStatus.getState().setStatus("read-error");
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Saving is disabled to protect existing data"
    );
  } finally {
    unmount();
    usePersistenceStatus.getState().setStatus("ok");
  }
});

it("explains a cross-tab conflict and offers to reload", () => {
  const { unmount } = render(<App />);

  try {
    act(() => {
      usePersistenceStatus.getState().setStatus("conflict");
    });

    const alert = screen.getByRole("alert");

    expect(alert).toHaveTextContent("The saved list changed");
    expect(alert).toHaveTextContent("Changes in this tab are not saved");
    expect(
      screen.getByRole("button", {
        name: "Discard local changes and reload",
      })
    ).toBeVisible();
  } finally {
    unmount();
    usePersistenceStatus.getState().setStatus("ok");
  }
});

it("shows the account panel alongside the task interface", () => {
  render(<App account={<AuthPanel status="ready" session={null} />} />);

  expect(screen.getByRole("heading", { name: "Stay Organized" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Sign in" })).toBeVisible();
});

it("does not show synchronized while local changes are saving", () => {
  const retry = vi.fn();
  const { rerender, unmount } = render(
    <AccountSyncStatus sync={{ state: "synced", retry }} />
  );

  try {
    expect(screen.getByText("Synced with your account")).toBeVisible();
    expect(screen.getByText("Saved on this device.")).toBeVisible();

    act(() => {
      usePersistenceStatus.getState().setPendingWrites(1);
    });

    expect(screen.getByText("Saving changes...")).toBeVisible();
    expect(screen.queryByText("Changes synchronized.")).not.toBeInTheDocument();
    expect(screen.queryByText("Saved on this device.")).not.toBeInTheDocument();

    act(() => {
      usePersistenceStatus.getState().setPendingWrites(0);
    });

    rerender(<AccountSyncStatus sync={{ state: "error", retry }} />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Changes could not be synchronized"
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry sync" }));
    expect(retry).toHaveBeenCalledOnce();
  } finally {
    unmount();
    usePersistenceStatus.getState().setPendingWrites(0);
  }
});
