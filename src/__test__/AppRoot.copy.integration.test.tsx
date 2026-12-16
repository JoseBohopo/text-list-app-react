import { StrictMode } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IDBFactory } from "fake-indexeddb";
import { expect, it, vi } from "vitest";
import AppRoot from "../AppRoot";
import { accountListKey, readList, saveList } from "../store/indexedDbStorage";
import { readPendingGuestCopy } from "../store/guestCopyPending";
import { hasUnsettledWorkspace } from "../store/useListStore";
import type { Item } from "../store/types/useListStore.types";
import type { PersistedList } from "../store/validatePersistedState";
import { saveSyncCheckpoint } from "../store/syncCheckpoint";
import { startAccountSynchronization } from "../store/accountSyncController";

const { useAuthSession, onReload } = vi.hoisted(() => ({
  useAuthSession: vi.fn(),
  onReload: vi.fn(),
}));

vi.mock("../store/accountSyncController", () => ({
  startAccountSynchronization: vi.fn(),
}));

vi.mock("../hooks/useAuthSession", () => ({ useAuthSession }));

vi.mock("../components/Auth/GuestTasksCopy", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../components/Auth/GuestTasksCopy")>();

  return {
    GuestTasksCopy: ({ userId }: { userId: string }) => (
      <actual.GuestTasksCopy userId={userId} onReload={onReload} />
    ),
  };
});

function task(id: number, text: string): Item {
  return {
    id,
    text,
    selected: false,
    priority: "medium",
    category: "personal",
    completed: false,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function list(items: Item[]): PersistedList {
  return {
    state: {
      items,
      focusedIndex: 0,
      history: [],
      filters: { search: "", showCompleted: true },
    },
    version: 0,
  };
}

it("prepares only the selected guest task before reloading", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const user = userEvent.setup();

  try {
    const accountKey = accountListKey("user-1");
    const guest = list([task(1, "Guest first"), task(2, "Guest second")]);
    const account = list([task(1, "Account task")]);

    await saveList(null, JSON.stringify(guest));
    await saveList(null, JSON.stringify(account), accountKey);

    expect(
      await saveSyncCheckpoint(accountKey, null, {
        snapshot: {},
        pending: null,
      })
    ).toEqual({ status: "saved", revision: 1 });

    useAuthSession.mockReturnValue({
      status: "ready",
      session: { user: { id: "user-1", email: "user@example.com" } },
    });

    const retrySync = vi.fn();
    const stopSync = vi.fn();

    vi.mocked(startAccountSynchronization).mockImplementation(
      (_userId, onState) => {
        onState("error");
        return { retry: retrySync, stop: stopSync };
      }
    );

    const { rerender, unmount } = render(
      <StrictMode>
        <AppRoot />
      </StrictMode>
    );

    try {
      await screen.findByText("Guest tasks found");

      expect(startAccountSynchronization).toHaveBeenCalledWith(
        "user-1",
        expect.any(Function)
      );
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Changes could not be synchronized"
      );

      await user.click(screen.getByRole("button", { name: "Retry sync" }));
      expect(retrySync).toHaveBeenCalledOnce();

      await waitFor(() => {
        expect(hasUnsettledWorkspace()).toBe(false);
      });

      await user.click(screen.getByRole("button", { name: "Choose tasks" }));

      const dialog = screen.getByRole("dialog");
      await user.click(
        within(dialog).getByRole("checkbox", { name: /Guest second/ })
      );
      await user.click(
        within(dialog).getByRole("button", { name: "Copy 1 task" })
      );

      await waitFor(() => {
        expect(onReload).toHaveBeenCalledOnce();
      });

      const request = await readPendingGuestCopy(accountKey);

      expect(request).toMatchObject({
        accountKey,
        guestRevision: 2,
        accountRevision: 1,
        selectedIds: [2],
      });
      expect(request?.operationId).toBeTruthy();
      expect(await readList(accountKey)).toEqual({
        revision: 1,
        value: account,
      });

      const savedGuest = await readList();
      if (!savedGuest?.value) throw new Error("Guest list was not saved");

      expect(savedGuest).toMatchObject({ revision: 2, value: guest });

      const identities = savedGuest.value.state.items.map(
        (item) => item.taskIdentity
      );

      expect(
        identities.every((id) => typeof id === "string" && id.length > 0)
      ).toBe(true);
      expect(new Set(identities).size).toBe(guest.state.items.length);
      const previousStops = stopSync.mock.calls.length;
      useAuthSession.mockReturnValue({ status: "ready", session: null });

      rerender(
        <StrictMode>
          <AppRoot />
        </StrictMode>
      );

      expect(stopSync).toHaveBeenCalledTimes(previousStops + 1);
      expect(
        await screen.findByRole("heading", { name: "Account changed" })
      ).toBeVisible();
    } finally {
      unmount();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
