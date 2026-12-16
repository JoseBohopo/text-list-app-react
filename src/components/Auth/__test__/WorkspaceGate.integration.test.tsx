import { StrictMode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { expect, it, vi } from "vitest";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { WorkspaceGate } from "../WorkspaceGate";
import { useListStore } from "../../../store/useListStore";
import { usePersistenceStatus } from "../../../store/usePersistenceStatus";
import {
  accountListKey,
  readList,
  saveList,
} from "../../../store/indexedDbStorage";
import { saveSyncCheckpoint } from "../../../store/syncCheckpoint";

const { onAuthStateChange, unsubscribe } = vi.hoisted(() => ({
  onAuthStateChange: vi.fn(),
  unsubscribe: vi.fn(),
}));

vi.mock("../../../utils/supabase", () => ({
  getSupabaseClient: () => ({ auth: { onAuthStateChange } }),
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

function savedList(text: string) {
  return {
    state: {
      items: [
        {
          id: 1,
          text,
          selected: false,
          priority: "medium",
          category: "personal",
          completed: false,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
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

it("preserves unsaved account tasks when the session changes", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

  let emitAuthChange: (
    event: AuthChangeEvent,
    currentSession: Session | null
  ) => void = () => {
    throw new Error("Authentication has not started");
  };

  onAuthStateChange.mockImplementation((callback: typeof emitAuthChange) => {
    emitAuthChange = callback;
    callback("INITIAL_SESSION", session);
    return { data: { subscription: { unsubscribe } } };
  });

  try {
    const accountKey = accountListKey(session.user.id);
    const guest = savedList("Guest task");
    const account = savedList("Account task");
    await saveSyncCheckpoint(accountKey, null, {
      snapshot: {},
      pending: null,
    });

    await saveList(null, JSON.stringify(guest));
    await saveList(null, JSON.stringify(account), accountKey);

    const { unmount } = render(
      <StrictMode>
        <WorkspaceGate>{() => <Tasks />}</WorkspaceGate>
      </StrictMode>
    );

    try {
      expect(await screen.findByText("Account task")).toBeVisible();
      expect(screen.queryByText("Guest task")).not.toBeInTheDocument();

      act(() => {
        useListStore.getState().addItem("Saved before switch");
        emitAuthChange("SIGNED_OUT", null);
      });

      expect(
        await screen.findByRole("heading", { name: "Account changed" })
      ).toBeVisible();

      await waitFor(() => {
        expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
        expect(usePersistenceStatus.getState().status).toBe("ok");
      });

      expect(await readList(accountKey)).toMatchObject({
        revision: 2,
        value: {
          state: {
            items: [{ text: "Account task" }, { text: "Saved before switch" }],
          },
        },
      });
      expect(await readList()).toEqual({ revision: 1, value: guest });

      act(() => emitAuthChange("SIGNED_IN", session));

      expect(await screen.findByText("Saved before switch")).toBeVisible();

      const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
        throw new Error("Storage unavailable");
      });

      try {
        act(() => {
          useListStore.getState().addItem("Unsaved task");
        });

        await waitFor(() => {
          expect(usePersistenceStatus.getState().status).toBe("write-error");
          expect(usePersistenceStatus.getState().pendingWrites).toBe(0);
        });

        const invalidSession = {
          ...session,
          user: { ...session.user, id: "" },
        };

        act(() => emitAuthChange("SIGNED_IN", invalidSession));

        expect(screen.getByRole("alert")).toHaveTextContent(
          "Could not identify the account."
        );

        const invalidRecovery = await screen.findByRole("textbox", {
          name: "Tasks currently in this tab:",
        });

        expect(invalidRecovery).toHaveValue(
          JSON.stringify(useListStore.getState().items, null, 2)
        );

        act(() => emitAuthChange("SIGNED_OUT", null));

        const recovery = await screen.findByRole("textbox", {
          name: "Tasks currently in this tab:",
        });
        const items = useListStore.getState().items;

        expect(items.map((item) => item.text)).toEqual([
          "Account task",
          "Saved before switch",
          "Unsaved task",
        ]);
        expect(recovery).toHaveValue(JSON.stringify(items, null, 2));
        expect(screen.queryByText("Account task")).not.toBeInTheDocument();
        expect(screen.queryByText("Guest task")).not.toBeInTheDocument();

        open.mockRestore();

        expect(await readList(accountKey)).toMatchObject({
          revision: 2,
          value: {
            state: {
              items: [
                { text: "Account task" },
                { text: "Saved before switch" },
              ],
            },
          },
        });
        expect(await readList()).toEqual({ revision: 1, value: guest });
      } finally {
        open.mockRestore();
      }
    } finally {
      unmount();
    }
  } finally {
    consoleError.mockRestore();
    vi.unstubAllGlobals();
  }
});
