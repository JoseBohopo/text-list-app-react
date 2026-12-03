import { LIST_KEY } from "./indexedDbStorage";
import type { ListKey } from "./indexedDbStorage";

export function openListSync(
  onUpdate: () => void,
  onError: (event: MessageEvent<unknown>) => void,
  key: ListKey = LIST_KEY
) {
  const name = key === LIST_KEY ? "text-list-app" : `text-list-app:${key}`;
  const channel = new BroadcastChannel(name);

  channel.onmessage = (event: MessageEvent<unknown>) => {
    if (event.data === "list-updated") {
      onUpdate();
    }
  };

  channel.onmessageerror = (event) => {
    onError(event);
  };

  return {
    notify: () => channel.postMessage("list-updated"),
    close: () => channel.close(),
  };
}
