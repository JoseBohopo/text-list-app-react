import type { PersistStorage } from "zustand/middleware";
import type { PersistedList } from "./validatePersistedState";
import { LIST_KEY } from "./indexedDbStorage";
import type { ListKey, SaveResult } from "./indexedDbStorage";
import { createIndexedDbSession } from "./indexedDbSession";

function checkName(name: string) {
  if (name !== LIST_KEY) {
    throw new Error("Unexpected storage key");
  }
}
export function createIndexedDbPersistence(key: ListKey = LIST_KEY) {
  const session = createIndexedDbSession(key);
  let candidate: Awaited<ReturnType<typeof session.read>> | undefined;
  let reading = false;

  const storage: PersistStorage<PersistedList["state"], Promise<SaveResult>> = {
    async getItem(name) {
      checkName(name);

      if (reading || candidate !== undefined) {
        throw new Error("A task storage read is already in progress");
      }

      reading = true;
      try {
        candidate = await session.read();
        return candidate.record?.value ?? null;
      } finally {
        reading = false;
      }
    },

    setItem(name, value) {
      checkName(name);
      return session.save(JSON.stringify(value));
    },

    removeItem(name) {
      checkName(name);
      return session.save(null);
    },
  };

  function adoptRead() {
    if (candidate === undefined) {
      throw new Error("No task storage read to adopt");
    }

    const current = candidate;
    candidate = undefined;
    return session.adopt(current);
  }

  function discardRead() {
    candidate = undefined;
  }

  function hasUnsettledWork() {
    return reading || candidate !== undefined || session.hasUnsettledWork();
  }

  return { storage, adoptRead, discardRead, hasUnsettledWork };
}
