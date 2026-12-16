import { StrictMode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Session } from "@supabase/supabase-js";
import type { Item } from "../../../store/types/useListStore.types";
import { WorkspaceGate } from "../WorkspaceGate";

import userEvent from "@testing-library/user-event";
import { readSyncCheckpoint } from "../../../store/syncCheckpoint";
import {
  InitialSyncRemoteError,
  prepareInitialSync,
  savePreparedInitialSync,
} from "../../../store/initializeCloudCheckpoint";

const {
  useAuthSession,
  finishGuestCopy,
  initializeWorkspace,
  readPendingGuestCopy,
  executePendingGuestCopy,
  hasUnsettledWorkspace,
} = vi.hoisted(() => ({
  useAuthSession: vi.fn(),
  finishGuestCopy: vi.fn(),
  initializeWorkspace: vi.fn(),
  readPendingGuestCopy: vi.fn(),
  executePendingGuestCopy: vi.fn(),
  hasUnsettledWorkspace: vi.fn(),
}));

vi.mock("../../../hooks/useAuthSession", () => ({ useAuthSession }));
vi.mock("../../../store/useListStore", () => ({
  initializeWorkspace,
  hasUnsettledWorkspace,
  useListStore: (select: (state: { items: Item[] }) => unknown) =>
    select({ items: [] }),
}));

vi.mock("../../../store/guestCopyPending", () => ({
  readPendingGuestCopy,
  executePendingGuestCopy,
  finishGuestCopy,
}));

vi.mock("../../../store/syncCheckpoint", () => ({
  readSyncCheckpoint: vi.fn().mockResolvedValue({
    revision: 1,
    value: { snapshot: {}, pending: null },
  }),
}));

vi.mock("../../../utils/supabase", () => ({
  getSupabaseClient: vi.fn(),
}));

vi.mock("../../../store/initializeCloudCheckpoint", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../store/initializeCloudCheckpoint")
    >();

  return {
    ...actual,
    prepareInitialSync: vi.fn(),
    savePreparedInitialSync: vi.fn(),
  };
});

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
  hasUnsettledWorkspace.mockReset();
  hasUnsettledWorkspace.mockReturnValue(true);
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

it("opens local tasks and warns when initial sync fails", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

  try {
    useAuthSession.mockReturnValue({ status: "ready", session });
    vi.mocked(readSyncCheckpoint).mockResolvedValueOnce(null);
    vi.mocked(prepareInitialSync).mockRejectedValueOnce(
      new InitialSyncRemoteError(new Error("Network unavailable"))
    );

    render(gate());

    expect(await screen.findByText("Tasks ready: ready")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not synchronize tasks"
    );
  } finally {
    consoleError.mockRestore();
  }
});

it("does not hide checkpoint storage errors as sync failures", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

  try {
    useAuthSession.mockReturnValue({ status: "ready", session });
    vi.mocked(readSyncCheckpoint).mockRejectedValueOnce(
      new Error("IndexedDB unavailable")
    );

    render(gate());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load tasks"
    );
    expect(screen.queryByText("Tasks ready: ready")).not.toBeInTheDocument();
    expect(initializeWorkspace).not.toHaveBeenCalled();
  } finally {
    consoleError.mockRestore();
  }
});

it("does not retry synchronization while local changes are unsettled", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

  try {
    useAuthSession.mockReturnValue({ status: "ready", session });
    vi.mocked(readSyncCheckpoint).mockResolvedValueOnce(null);
    vi.mocked(prepareInitialSync).mockRejectedValueOnce(
      new InitialSyncRemoteError(new Error("Network unavailable"))
    );

    render(
      <StrictMode>
        <WorkspaceGate>
          {() => (
            <>
              <p>Tasks ready: ready</p>
              <input aria-label="Draft" />
            </>
          )}
        </WorkspaceGate>
      </StrictMode>
    );

    await screen.findByText("Tasks ready: ready");
    await userEvent.type(
      screen.getByRole("textbox", { name: "Draft" }),
      "My draft"
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry sync" }));

    expect(screen.getByRole("textbox", { name: "Draft" })).toHaveValue(
      "My draft"
    );

    expect(
      screen.getByText("Wait for local changes to finish saving.")
    ).toBeVisible();
    expect(screen.getByText("Tasks ready: ready")).toBeVisible();
  } finally {
    consoleError.mockRestore();
  }
});

it("preserves a draft after a successful sync retry", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

  try {
    hasUnsettledWorkspace.mockReturnValue(false);
    useAuthSession.mockReturnValue({ status: "ready", session });
    vi.mocked(readSyncCheckpoint)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    vi.mocked(prepareInitialSync)
      .mockRejectedValueOnce(new InitialSyncRemoteError(new Error("Offline")))
      .mockResolvedValueOnce({
        userId: "user-1",
        localRecord: null,
        localList: {
          state: {
            items: [],
            focusedIndex: 0,
            history: [],
            filters: { search: "", showCompleted: true },
          },
          version: 0,
        },
        remoteRows: [],
        result: { status: "ready", items: [], history: [], snapshot: {} },
      });
    vi.mocked(savePreparedInitialSync).mockResolvedValueOnce({
      status: "saved",
      revision: 1,
    });

    render(
      <StrictMode>
        <WorkspaceGate>{() => <input aria-label="Draft" />}</WorkspaceGate>
      </StrictMode>
    );

    const draft = await screen.findByRole("textbox", { name: "Draft" });
    await userEvent.type(draft, "My draft");
    await userEvent.click(screen.getByRole("button", { name: "Retry sync" }));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Retry sync" })).toBeNull()
    );
    expect(screen.getByRole("textbox", { name: "Draft" })).toHaveValue(
      "My draft"
    );
  } finally {
    consoleError.mockRestore();
  }
});
