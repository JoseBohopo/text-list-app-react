import type { PersistedList } from "./validatePersistedState";

export function prepareAccountIdentityMigration(
  list: PersistedList
): PersistedList {
  const currentIdentities = list.state.items.flatMap((item) =>
    item.taskIdentity === undefined ? [] : [item.taskIdentity]
  );

  if (
    currentIdentities.some((identity) => !identity.trim()) ||
    new Set(currentIdentities).size !== currentIdentities.length
  ) {
    throw new Error("Invalid or duplicate task identity");
  }

  const historicalIdentities = list.state.history.flatMap((snapshot) =>
    snapshot.items.flatMap((item) =>
      item.taskIdentity === undefined ? [] : [item.taskIdentity]
    )
  );

  const usedIdentities = new Set([
    ...currentIdentities,
    ...historicalIdentities,
  ]);

  const items = list.state.items.map((item) => {
    if (item.taskIdentity !== undefined) return item;

    const identity = crypto.randomUUID();

    if (usedIdentities.has(identity)) {
      throw new Error("Generated task identity already exists");
    }

    usedIdentities.add(identity);
    return { ...item, taskIdentity: identity };
  });

  return {
    ...list,
    state: { ...list.state, items, history: [] },
  };
}
