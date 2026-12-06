import type { ListStore } from "./types/useListStore.types";

export const HISTORY_LIMIT = 20;

export const pushHistory = (
  state: Pick<ListStore, "items" | "focusedIndex" | "history">
) => [
  ...state.history.slice(-(HISTORY_LIMIT - 1)),
  {
    items: state.items.map((item) => ({ ...item })),
    focusedIndex: state.focusedIndex,
  },
];
