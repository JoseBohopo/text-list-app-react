export function openListSync(
  onUpdate: () => void,
  onError: (event: MessageEvent<unknown>) => void
) {
  const channel = new BroadcastChannel("text-list-app");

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
