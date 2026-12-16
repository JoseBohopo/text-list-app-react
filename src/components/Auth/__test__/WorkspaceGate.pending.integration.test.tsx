import { StrictMode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { expect, it, vi } from "vitest";
import { WorkspaceGate } from "../WorkspaceGate";
import {
  accountListKey,
  readList,
  saveList,
} from "../../../store/indexedDbStorage";
import {
  beginGuestCopy,
  readPendingGuestCopy,
  finishGuestCopy,
} from "../../../store/guestCopyPending";
import { useListStore } from "../../../store/useListStore";
import type { Item } from "../../../store/types/useListStore.types";
import type { PersistedList } from "../../../store/validatePersistedState";
import { saveSyncCheckpoint } from "../../../store/syncCheckpoint";

const { useAuthSession } = vi.hoisted(() => ({
  useAuthSession: vi.fn(),
}));

vi.mock("../../../hooks/useAuthSession", () => ({ useAuthSession }));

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

function Tasks() {
  const items = useListStore((state) => state.items);

  return (
    <ul>
      {items.map((item) => (
        <li key={item.id}>{item.text}</li>
      ))}
    </ul>
  );
}

it("copies a pending selection before loading the account", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());

  try {
    const accountKey = accountListKey("user-1");
    const guest = list([task(1, "First guest"), task(2, "Second guest")]);
    const account = list([task(1, "Account task")]);

    await saveList(null, JSON.stringify(guest));
    await saveList(null, JSON.stringify(account), accountKey);

    expect(
      await saveSyncCheckpoint(accountKey, null, {
        snapshot: {},
        pending: null,
      })
    ).toEqual({ status: "saved", revision: 1 });

    const request = {
      operationId: "pending-copy",
      accountKey,
      guestRevision: 1,
      accountRevision: 1,
      selectedIds: [2],
    };

    await beginGuestCopy(request);

    useAuthSession.mockReturnValue({
      status: "ready",
      session: { user: { id: "user-1" } },
    });

    const { unmount } = render(
      <StrictMode>
        <WorkspaceGate>{() => <Tasks />}</WorkspaceGate>
      </StrictMode>
    );

    try {
      expect(await screen.findByText("Guest tasks copied.")).toBeVisible();
      expect(screen.getByText("Account task")).toBeVisible();
      expect(screen.getByText("Second guest")).toBeVisible();
      expect(screen.queryByText("First guest")).not.toBeInTheDocument();

      expect(await readList(accountKey)).toMatchObject({
        revision: 2,
        value: {
          state: {
            items: [{ text: "Account task" }, { text: "Second guest" }],
          },
        },
      });
      expect(await readList()).toEqual({ revision: 1, value: guest });
      await waitFor(async () => {
        expect(await readPendingGuestCopy(accountKey)).toBeNull();
      });

      const nextRequest = {
        ...request,
        operationId: "next-copy",
        accountRevision: 2,
        selectedIds: [1],
      };

      expect(await beginGuestCopy(nextRequest)).toMatchObject({
        status: "created",
      });
      expect(await finishGuestCopy(nextRequest)).toMatchObject({
        status: "cancelled",
      });

      act(() => {
        useListStore.getState().addItem("After copy");
      });

      await waitFor(async () => {
        expect((await readList(accountKey))?.revision).toBe(3);
      });

      await waitFor(async () => {
        expect(await readPendingGuestCopy(accountKey)).toBeNull();
      });
    } finally {
      unmount();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
