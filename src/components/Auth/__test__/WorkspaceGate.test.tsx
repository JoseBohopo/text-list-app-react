import { StrictMode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Session } from "@supabase/supabase-js";
import type { Item } from "../../../store/types/useListStore.types";
import { WorkspaceGate } from "../WorkspaceGate";

import userEvent from "@testing-library/user-event";

const {
  useAuthSession,
  finishGuestCopy,
  initializeWorkspace,
  readPendingGuestCopy,
  executePendingGuestCopy,
} = vi.hoisted(() => ({
  useAuthSession: vi.fn(),
  finishGuestCopy: vi.fn(),
  initializeWorkspace: vi.fn(),
  readPendingGuestCopy: vi.fn(),
  executePendingGuestCopy: vi.fn(),
}));

vi.mock("../../../hooks/useAuthSession", () => ({ useAuthSession }));
vi.mock("../../../store/useListStore", () => ({
  initializeWorkspace,
  hasUnsettledWorkspace: () => true,
  useListStore: (select: (state: { items: Item[] }) => unknown) =>
    select({ items: [] }),
}));

vi.mock("../../../store/guestCopyPending", () => ({
  readPendingGuestCopy,
  executePendingGuestCopy,
  finishGuestCopy,
}));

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

function gate() {
  return (
    <StrictMode>
      <WorkspaceGate>
        {(auth) => <p>Tasks ready: {auth.status}</p>}
      </WorkspaceGate>
    </StrictMode>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  initializeWorkspace.mockResolvedValue(undefined);
  readPendingGuestCopy.mockResolvedValue(null);
  executePendingGuestCopy.mockReset();
  finishGuestCopy.mockReset();
  finishGuestCopy.mockResolvedValue({ status: "copied", revision: 1 });
});

it("waits for the session and the account workspace", async () => {
  let finish: () => void = () => {
    throw new Error("Initialization has not started");
  };

  initializeWorkspace.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  useAuthSession.mockReturnValue({ status: "loading", session: null });

  const { rerender } = render(gate());

  expect(screen.getByRole("heading", { name: "Stay Organized" })).toBeVisible();

  expect(initializeWorkspace).not.toHaveBeenCalled();
  expect(screen.queryByText("Tasks ready: ready")).not.toBeInTheDocument();

  useAuthSession.mockReturnValue({ status: "ready", session });
  rerender(gate());

  await waitFor(() => {
    expect(initializeWorkspace).toHaveBeenCalledOnce();
    expect(initializeWorkspace).toHaveBeenCalledWith("account:user-1");
  });

  expect(screen.queryByText("Tasks ready: ready")).not.toBeInTheDocument();

  await act(async () => {
    finish();
    await Promise.resolve();
  });

  expect(await screen.findByText("Tasks ready: ready")).toBeVisible();
});

it("does not show the old workspace if the session changes while loading", async () => {
  let finish: () => void = () => {
    throw new Error("Initialization has not started");
  };

  initializeWorkspace.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  useAuthSession.mockReturnValue({ status: "ready", session });

  const { rerender } = render(gate());

  await waitFor(() => {
    expect(initializeWorkspace).toHaveBeenCalledWith("account:user-1");
  });

  useAuthSession.mockReturnValue({ status: "ready", session: null });
  rerender(gate());

  expect(
    await screen.findByRole("heading", { name: "Account changed" })
  ).toBeVisible();

  await act(async () => {
    finish();
    await Promise.resolve();
  });

  expect(screen.queryByText("Tasks ready: ready")).not.toBeInTheDocument();
  expect(initializeWorkspace).toHaveBeenCalledOnce();
});

it.each(["ready", "error"])(
  "loads guest tasks when auth status is %s",
  async (status) => {
    useAuthSession.mockReturnValue({ status, session: null });

    render(gate());

    expect(await screen.findByText(`Tasks ready: ${status}`)).toBeVisible();
    expect(initializeWorkspace).toHaveBeenCalledWith("listStore");
  }
);

it("reports a workspace initialization failure", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

  try {
    useAuthSession.mockReturnValue({ status: "ready", session: null });
    initializeWorkspace.mockRejectedValue(new Error("Storage unavailable"));

    render(gate());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load tasks. Please reload the page."
    );
    expect(screen.queryByText("Tasks ready: ready")).not.toBeInTheDocument();
  } finally {
    consoleError.mockRestore();
  }
});

it("copies pending tasks before initializing the account workspace", async () => {
  const request = {
    operationId: "copy-1",
    accountKey: "account:user-1",
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  let finishCopy: () => void = () => {
    throw new Error("Copy has not started");
  };

  readPendingGuestCopy.mockResolvedValue(request);
  executePendingGuestCopy.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishCopy = () => resolve({ status: "copied", revision: 1 });
      })
  );
  useAuthSession.mockReturnValue({ status: "ready", session });

  render(gate());

  await waitFor(() => {
    expect(executePendingGuestCopy).toHaveBeenCalledWith(request);
  });

  expect(screen.getByText("Copying tasks...")).toBeVisible();
  expect(initializeWorkspace).not.toHaveBeenCalled();

  await act(async () => {
    finishCopy();
    await Promise.resolve();
  });

  expect(await screen.findByText("Tasks ready: ready")).toBeVisible();
  expect(initializeWorkspace).toHaveBeenCalledWith("account:user-1");
});

it("does not copy for the previous account after the session changes", async () => {
  const request = {
    operationId: "copy-1",
    accountKey: "account:user-1",
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  let finishRead: () => void = () => {
    throw new Error("Pending copy read has not started");
  };

  readPendingGuestCopy.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishRead = () => resolve(request);
      })
  );
  useAuthSession.mockReturnValue({ status: "ready", session });

  const { rerender } = render(gate());

  await waitFor(() => {
    expect(readPendingGuestCopy).toHaveBeenCalledWith("account:user-1");
  });

  useAuthSession.mockReturnValue({ status: "ready", session: null });
  rerender(gate());

  expect(await screen.findByText("Tasks ready: ready")).toBeVisible();

  await act(async () => {
    finishRead();
    await Promise.resolve();
  });

  expect(executePendingGuestCopy).not.toHaveBeenCalled();
  expect(initializeWorkspace).toHaveBeenCalledWith("listStore");
  expect(initializeWorkspace).not.toHaveBeenCalledWith("account:user-1");
});

it("cancels a conflicting copy before loading the account", async () => {
  const user = userEvent.setup();
  const request = {
    operationId: "copy-conflict",
    accountKey: "account:user-1",
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  useAuthSession.mockReturnValue({ status: "ready", session });
  readPendingGuestCopy.mockResolvedValueOnce(request).mockResolvedValue(null);
  executePendingGuestCopy.mockResolvedValue({
    status: "conflict",
    source: "guest",
  });
  finishGuestCopy.mockResolvedValue({ status: "cancelled" });

  render(gate());

  expect(await screen.findByRole("alert")).toHaveTextContent("Tasks changed");
  expect(initializeWorkspace).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Cancel copy" }));

  expect(finishGuestCopy).toHaveBeenCalledWith(request, {
    preserveCopied: true,
  });
  expect(await screen.findByText("Tasks ready: ready")).toBeVisible();
  expect(initializeWorkspace).toHaveBeenCalledWith("account:user-1");
});

it("recovers a copy that completed before cancellation", async () => {
  const user = userEvent.setup();
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const request = {
    operationId: "copy-completed",
    accountKey: "account:user-1",
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  try {
    useAuthSession.mockReturnValue({ status: "ready", session });
    readPendingGuestCopy.mockResolvedValue(request);
    executePendingGuestCopy
      .mockRejectedValueOnce(new Error("Notification failed"))
      .mockResolvedValueOnce({ status: "already-copied", revision: 1 });
    finishGuestCopy.mockResolvedValue({ status: "copied", revision: 1 });

    render(gate());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not finish copying"
    );
    expect(initializeWorkspace).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Cancel copy" }));

    expect(finishGuestCopy).toHaveBeenCalledWith(request, {
      preserveCopied: true,
    });
    expect(await screen.findByText("Guest tasks copied.")).toBeVisible();
    expect(executePendingGuestCopy).toHaveBeenCalledTimes(2);
    expect(initializeWorkspace).toHaveBeenCalledWith("account:user-1");
  } finally {
    consoleError.mockRestore();
  }
});

it("does not show the previous account after a copy finishes", async () => {
  const request = {
    operationId: "copy-in-progress",
    accountKey: "account:user-1",
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  let finishCopy: () => void = () => {
    throw new Error("Copy has not started");
  };

  readPendingGuestCopy.mockResolvedValue(request);
  executePendingGuestCopy.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishCopy = () => resolve({ status: "copied", revision: 1 });
      })
  );
  useAuthSession.mockReturnValue({ status: "ready", session });

  const { rerender } = render(gate());

  expect(await screen.findByText("Copying tasks...")).toBeVisible();

  useAuthSession.mockReturnValue({ status: "ready", session: null });
  rerender(gate());

  expect(await screen.findByText("Tasks ready: ready")).toBeVisible();

  await act(async () => {
    finishCopy();
    await Promise.resolve();
  });

  expect(screen.queryByText("Guest tasks copied.")).not.toBeInTheDocument();
  expect(initializeWorkspace).toHaveBeenCalledWith("listStore");
  expect(initializeWorkspace).not.toHaveBeenCalledWith("account:user-1");
});

it("reports a failure to finalize a completed copy", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const request = {
    operationId: "copy-finalization-error",
    accountKey: "account:user-1",
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  try {
    useAuthSession.mockReturnValue({ status: "ready", session });
    readPendingGuestCopy.mockResolvedValue(request);
    executePendingGuestCopy.mockResolvedValue({
      status: "copied",
      revision: 1,
    });
    finishGuestCopy.mockRejectedValue(new Error("Storage unavailable"));

    render(gate());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not finish copying"
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    expect(screen.queryByText("Guest tasks copied.")).not.toBeInTheDocument();
  } finally {
    consoleError.mockRestore();
  }
});

it("automatically hides the success message after five seconds", async () => {
  vi.useFakeTimers();

  const request = {
    operationId: "copy-auto-dismiss",
    accountKey: "account:user-1",
    guestRevision: 1,
    accountRevision: null,
    selectedIds: [1],
  };

  useAuthSession.mockReturnValue({ status: "ready", session });
  readPendingGuestCopy.mockResolvedValue(request);
  executePendingGuestCopy.mockResolvedValue({
    status: "copied",
    revision: 1,
  });

  const { rerender, unmount } = render(gate());

  try {
    await act(async () => {});

    expect(screen.getByText("Guest tasks copied.")).toBeVisible();

    act(() => {
      vi.advanceTimersByTime(4999);
    });

    expect(screen.getByText("Guest tasks copied.")).toBeVisible();
    const workspace = screen.getByText("Tasks ready: ready");

    rerender(gate());

    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(screen.getByText("Tasks ready: ready")).toBe(workspace);
    expect(screen.queryByText("Guest tasks copied.")).not.toBeInTheDocument();
    expect(screen.getByText("Tasks ready: ready")).toBeVisible();
    expect(finishGuestCopy).toHaveBeenCalledOnce();
  } finally {
    unmount();
    vi.useRealTimers();
  }
});
