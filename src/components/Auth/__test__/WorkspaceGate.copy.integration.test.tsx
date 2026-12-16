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
} from "../../../store/guestCopyPending";
import { useListStore } from "../../../store/useListStore";
import type { Item } from "../../../store/types/useListStore.types";
import type { PersistedList } from "../../../store/validatePersistedState";
import { copyGuestTasks } from "../../../store/guestTaskCopyStorage";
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

it("recovers a committed copy and hydrates the current account revision", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());

  try {
    const accountKey = accountListKey("user-1");
    const guest = list([task(1, "Guest task")]);
    const account = list([task(1, "Account task")]);

    await saveList(null, JSON.stringify(guest));
    await saveList(null, JSON.stringify(account), accountKey);

    const request = {
      operationId: "copy-before-reload",
      accountKey,
      guestRevision: 1,
      accountRevision: 1,
      selectedIds: [1],
    };

    await beginGuestCopy(request);
    await expect(copyGuestTasks(request)).resolves.toEqual({
      status: "copied",
      revision: 2,
    });

    expect(
      await saveSyncCheckpoint(accountKey, null, {
        snapshot: {},
        pending: null,
      })
    ).toEqual({ status: "saved", revision: 1 });

    const copied = await readList(accountKey);
    if (!copied?.value) throw new Error("Copied list was not saved");

    const updated: PersistedList = {
      ...copied.value,
      state: {
        ...copied.value.state,
        items: [...copied.value.state.items, task(3, "Later task")],
      },
    };

    await expect(
      saveList(2, JSON.stringify(updated), accountKey)
    ).resolves.toEqual({
      status: "saved",
      revision: 3,
    });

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
      expect(screen.getByText("Guest task")).toBeVisible();
      expect(screen.getByText("Later task")).toBeVisible();
      expect(await readPendingGuestCopy(accountKey)).toBeNull();

      act(() => {
        useListStore.getState().addItem("After recovery");
      });

      await waitFor(async () => {
        const saved = await readList(accountKey);
        expect(saved?.revision).toBe(4);
        expect(saved?.value?.state.items.map((item) => item.text)).toEqual([
          "Account task",
          "Guest task",
          "Later task",
          "After recovery",
        ]);
      });

      await waitFor(async () => {
        expect(await readPendingGuestCopy(accountKey)).toBeNull();
      });

      expect(await readList()).toEqual({ revision: 1, value: guest });
    } finally {
      unmount();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
