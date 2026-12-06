import { StrictMode } from "react";
import { render, screen } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { expect, it, vi } from "vitest";
import AppRoot from "../AppRoot";
import { saveList } from "../store/indexedDbStorage";

vi.mock("../utils/supabase", () => ({
  getSupabaseClient: () => {
    throw new Error("Authentication unavailable");
  },
}));

it("loads guest tasks and explains that account access is unavailable", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

  try {
    await saveList(
      null,
      JSON.stringify({
        state: {
          items: [
            {
              id: 1,
              text: "Guest task",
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
      })
    );

    const { unmount } = render(
      <StrictMode>
        <AppRoot />
      </StrictMode>
    );

    try {
      expect(
        await screen.findByRole("button", { name: "Select Guest task" })
      ).toBeVisible();
      expect(
        screen.getByText(
          "Account access is unavailable. You can continue using local tasks."
        )
      ).toBeVisible();
    } finally {
      unmount();
    }
  } finally {
    consoleError.mockRestore();
    vi.unstubAllGlobals();
  }
});
