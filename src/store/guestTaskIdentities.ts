import type { PersistedList } from "./validatePersistedState";
import { readList, saveList } from "./indexedDbStorage";
import { openListSync } from "./listSync";

export function assignGuestTaskIdentities(list: PersistedList): PersistedList {
  if (list.state.items.every((item) => item.taskIdentity !== undefined)) {
    return list;
  }

  return {
    ...list,
    state: {
      ...list.state,
      items: list.state.items.map((item) =>
        item.taskIdentity === undefined
          ? { ...item, taskIdentity: crypto.randomUUID() }
          : item
      ),
    },
  };
}

export async function loadGuestTasksWithIdentities() {
  const record = await readList();

  if (!record?.value) return record;

  const migrated = assignGuestTaskIdentities(record.value);
  if (migrated === record.value) return record;

  const sync = openListSync(
    () => {},
    (error) => console.error("Task synchronization failed.", error)
  );

  try {
    const result = await saveList(record.revision, JSON.stringify(migrated));

    if (result.status === "conflict") {
      const current = await readList();

      if (
        current?.value?.state.items.every(
          (item) => item.taskIdentity !== undefined
        )
      ) {
        return current;
      }

      throw new Error("Guest tasks changed during identity migration");
    }

    sync.notify();
    return { revision: result.revision, value: migrated };
  } finally {
    sync.close();
  }
}
