import { expect, it } from "vitest";
import { prepareGuestTaskCopy } from "../prepareGuestTaskCopy";
import type { Item } from "../types/useListStore.types";
import type { PersistedList } from "../validatePersistedState";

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

it("copies selected completed tasks without changing either original list", () => {
  const completed: Item = {
    ...task(1, "Completed"),
    selected: true,
    completed: true,
    completedAt: "2026-01-02T00:00:00.000Z",
    dueDate: "2026-01-03T00:00:00.000Z",
    timeEstimate: "30min",
  };

  const guest = list([completed, task(2, "Not selected")]);
  guest.state.filters = { search: "hidden", showCompleted: false };

  const account = list([task(1, "Existing")]);
  account.state.filters = { search: "existing", showCompleted: false };

  const originalGuest = structuredClone(guest);
  const originalAccount = structuredClone(account);

  const result = prepareGuestTaskCopy(guest, account, [1]);

  expect(result.state.items).toEqual([
    account.state.items[0],
    { ...completed, id: 2, selected: false },
  ]);
  expect(result.state.filters).toEqual(account.state.filters);
  expect(result.state.history.at(-1)).toEqual({
    items: account.state.items,
    focusedIndex: account.state.focusedIndex,
  });
  expect(guest).toEqual(originalGuest);
  expect(account).toEqual(originalAccount);
});

it("copies all selected tasks into a new account list", () => {
  const guest = list([task(4, "First"), task(8, "Second")]);

  const result = prepareGuestTaskCopy(guest, null, [4, 8]);

  expect(result.state.items).toEqual([
    { ...guest.state.items[0], id: 1 },
    { ...guest.state.items[1], id: 2 },
  ]);
});

it.each([{ ids: [] }, { ids: [1, 1] }, { ids: [1, 999] }])(
  "rejects an invalid selection: $ids",
  ({ ids }) => {
    expect(() =>
      prepareGuestTaskCopy(list([task(1, "Guest")]), null, ids)
    ).toThrow();
  }
);

it("rejects a copy when new IDs would exceed the safe integer limit", () => {
  const guest = list([task(1, "Guest")]);
  const account = list([task(Number.MAX_SAFE_INTEGER, "Existing")]);

  expect(() => prepareGuestTaskCopy(guest, account, [1])).toThrow(
    "Task ID limit reached"
  );
});

it("assigns a different identity to each copy", () => {
  const guest = list([{ ...task(1, "Guest"), taskIdentity: "guest-id" }]);

  const first = prepareGuestTaskCopy(guest, null, [1]);
  const second = prepareGuestTaskCopy(guest, first, [1]);

  const firstIdentity = first.state.items[0].taskIdentity;
  const secondIdentity = second.state.items[1].taskIdentity;

  expect(typeof firstIdentity).toBe("string");
  expect(typeof secondIdentity).toBe("string");
  expect(firstIdentity).not.toBe("guest-id");
  expect(secondIdentity).not.toBe("guest-id");
  expect(secondIdentity).not.toBe(firstIdentity);
  expect(guest.state.items[0].taskIdentity).toBe("guest-id");
});
