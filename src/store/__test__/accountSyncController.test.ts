import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  synchronizeAccount,
  waitForAccountSynchronization,
} from "../cloudSyncCoordinator";
import {
  startAccountSynchronization,
  type AccountSyncState,
} from "../accountSyncController";
import { usePersistenceStatus } from "../usePersistenceStatus";

vi.mock("../cloudSyncCoordinator", () => ({
  synchronizeAccount: vi.fn(),
  waitForAccountSynchronization: vi.fn(),
}));

let stop: (() => void) | undefined;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(waitForAccountSynchronization).mockResolvedValue(undefined);
  vi.mocked(synchronizeAccount).mockResolvedValue(undefined);
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.restoreAllMocks();
  usePersistenceStatus.setState({ status: "ok", pendingWrites: 0 });
});

it("synchronizes again when a local write happens during sync", async () => {
  let finish = () => {};
  const first = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.mocked(synchronizeAccount).mockReturnValueOnce(first);

  const states: AccountSyncState[] = [];
  const sync = startAccountSynchronization("user-1", (state) => {
    states.push(state);
  });
  stop = () => sync.stop();

  await vi.waitFor(() => {
    expect(synchronizeAccount).toHaveBeenCalledOnce();
  });

  usePersistenceStatus.getState().setPendingWrites(1);
  usePersistenceStatus.getState().setPendingWrites(0);

  expect(states.at(-1)).toBe("pending");
  finish();

  await vi.waitFor(() => {
    expect(synchronizeAccount).toHaveBeenCalledTimes(2);
    expect(states.at(-1)).toBe("synced");
  });
});

it("reports an error and retries on request", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(synchronizeAccount).mockRejectedValueOnce(new Error("Offline"));

  const states: AccountSyncState[] = [];
  const sync = startAccountSynchronization("user-1", (state) => {
    states.push(state);
  });
  stop = () => sync.stop();

  await vi.waitFor(() => {
    expect(states.at(-1)).toBe("error");
  });

  sync.retry();

  await vi.waitFor(() => {
    expect(synchronizeAccount).toHaveBeenCalledTimes(2);
    expect(states.at(-1)).toBe("synced");
  });
});

it("does not start after being stopped while waiting", async () => {
  let finish = () => {};
  const waiting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.mocked(waitForAccountSynchronization).mockReturnValueOnce(waiting);

  const sync = startAccountSynchronization("user-1", () => {});
  sync.stop();

  finish();
  await waiting;
  await Promise.resolve();

  expect(synchronizeAccount).not.toHaveBeenCalled();
});

it("retries when the connection returns", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(synchronizeAccount).mockRejectedValueOnce(new Error("Offline"));

  const states: AccountSyncState[] = [];
  const sync = startAccountSynchronization("user-1", (state) => {
    states.push(state);
  });
  stop = () => sync.stop();

  await vi.waitFor(() => {
    expect(states.at(-1)).toBe("error");
  });

  window.dispatchEvent(new Event("online"));

  await vi.waitFor(() => {
    expect(synchronizeAccount).toHaveBeenCalledTimes(2);
    expect(states.at(-1)).toBe("synced");
  });

  sync.stop();
  const stateCount = states.length;
  window.dispatchEvent(new Event("online"));

  expect(states).toHaveLength(stateCount);
  expect(synchronizeAccount).toHaveBeenCalledTimes(2);
});

it("cancels an ongoing sync when stopped", async () => {
  let finish = () => {};
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.mocked(synchronizeAccount).mockReturnValueOnce(pending);

  const states: AccountSyncState[] = [];
  const sync = startAccountSynchronization("user-1", (state) => {
    states.push(state);
  });
  stop = () => sync.stop();

  await vi.waitFor(() => {
    expect(synchronizeAccount).toHaveBeenCalledOnce();
  });

  const signal = vi.mocked(synchronizeAccount).mock.calls[0][1];
  const statesBeforeStop = [...states];

  sync.stop();
  expect(signal.aborted).toBe(true);

  finish();
  await pending;
  await Promise.resolve();

  expect(states).toEqual(statesBeforeStop);
});
