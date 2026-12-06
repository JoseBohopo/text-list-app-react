import { pushHistory } from "./listHistory";
import type { PersistedList } from "./validatePersistedState";

export function prepareGuestTaskCopy(
  guest: PersistedList,
  account: PersistedList | null,
  selectedIds: readonly number[]
): PersistedList {
  const selected = new Set(selectedIds);

  if (selected.size === 0 || selected.size !== selectedIds.length) {
    throw new Error("Invalid task selection");
  }

  const tasks = guest.state.items.filter((item) => selected.has(item.id));

  if (tasks.length !== selected.size) {
    throw new Error("Some selected guest tasks no longer exist");
  }

  const destination: PersistedList = account ?? {
    state: {
      items: [],
      focusedIndex: 0,
      history: [],
      filters: { search: "", showCompleted: true },
    },
    version: 0,
  };

  const highestId = destination.state.items.reduce(
    (max, item) => Math.max(max, item.id),
    0
  );

  if (highestId > Number.MAX_SAFE_INTEGER - tasks.length) {
    throw new Error("Task ID limit reached");
  }

  const copiedTasks = tasks.map((item, index) => ({
    ...item,
    ...(item.taskIdentity !== undefined
      ? { taskIdentity: crypto.randomUUID() }
      : {}),
    id: highestId + index + 1,
    selected: false,
  }));

  return {
    ...destination,
    state: {
      ...destination.state,
      items: [...destination.state.items, ...copiedTasks],
      history: pushHistory(destination.state),
    },
  };
}
