import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { GuestTasksCopy } from "../GuestTasksCopy";

const { readList, beginGuestCopy, finishGuestCopy, hasUnsettledWorkspace } =
  vi.hoisted(() => ({
    readList: vi.fn(),
    beginGuestCopy: vi.fn(),
    finishGuestCopy: vi.fn(),
    hasUnsettledWorkspace: vi.fn(),
  }));

vi.mock("../../../store/indexedDbStorage", () => ({
  accountListKey: (id: string) => `account:${id}`,
  readList,
}));

vi.mock("../../../store/guestCopyPending", () => ({
  beginGuestCopy,
  finishGuestCopy,
}));

vi.mock("../../../store/useListStore", () => ({
  hasUnsettledWorkspace,
}));

vi.mock("../GuestTasksImport", () => ({
  GuestTasksImport: ({
    isCopying,
    error,
    onCopy,
  }: {
    isCopying: boolean;
    error: string | null;
    onCopy: (revision: number, ids: number[], recopyIds: number[]) => void;
  }) => (
    <>
      {error && <p role="alert">{error}</p>}
      <button disabled={isCopying} onClick={() => onCopy(7, [2], [])}>
        Copy
      </button>
      <button disabled={isCopying} onClick={() => onCopy(7, [2], [2])}>
        Copy again
      </button>
    </>
  ),
}));

beforeEach(() => {
  readList.mockReset();
  beginGuestCopy.mockReset();
  finishGuestCopy.mockReset();
  hasUnsettledWorkspace.mockReset().mockReturnValue(false);

  vi.spyOn(crypto, "randomUUID").mockReturnValue(
    "11111111-1111-4111-8111-111111111111"
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("saves the selected copy request before reloading", async () => {
  const user = userEvent.setup();
  const onReload = vi.fn();
  readList.mockResolvedValue({ revision: 4 });
  beginGuestCopy.mockResolvedValue({ status: "created" });

  render(<GuestTasksCopy userId="user-1" onReload={onReload} />);

  await user.click(screen.getByRole("button", { name: "Copy" }));

  expect(readList).toHaveBeenCalledWith("account:user-1");
  expect(beginGuestCopy).toHaveBeenCalledWith({
    operationId: "11111111-1111-4111-8111-111111111111",
    accountKey: "account:user-1",
    guestRevision: 7,
    accountRevision: 4,
    selectedIds: [2],
  });
  expect(onReload).toHaveBeenCalledOnce();
});

it("cancels the request instead of reloading if work becomes unsettled", async () => {
  const user = userEvent.setup();
  const onReload = vi.fn();
  readList.mockResolvedValue(null);
  beginGuestCopy.mockResolvedValue({ status: "created" });
  finishGuestCopy.mockResolvedValue({ status: "cancelled" });
  hasUnsettledWorkspace
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);

  render(<GuestTasksCopy userId="user-1" onReload={onReload} />);

  await user.click(screen.getByRole("button", { name: "Copy" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Wait until your changes are saved"
  );
  expect(finishGuestCopy).toHaveBeenCalledWith(
    {
      operationId: "11111111-1111-4111-8111-111111111111",
      accountKey: "account:user-1",
      guestRevision: 7,
      accountRevision: null,
      selectedIds: [2],
    },
    { preserveCopied: true }
  );
  expect(onReload).not.toHaveBeenCalled();
});

it("does not reload when the component unmounts during preparation", async () => {
  const user = userEvent.setup();
  const onReload = vi.fn();
  let finishBegin: () => void = () => {
    throw new Error("Preparation has not started");
  };

  readList.mockResolvedValue(null);
  beginGuestCopy.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishBegin = () => resolve({ status: "created" });
      })
  );

  const { unmount } = render(
    <GuestTasksCopy userId="user-1" onReload={onReload} />
  );

  await user.click(screen.getByRole("button", { name: "Copy" }));
  expect(beginGuestCopy).toHaveBeenCalledOnce();

  unmount();

  await act(async () => {
    finishBegin();
    await Promise.resolve();
  });

  expect(onReload).not.toHaveBeenCalled();
  expect(finishGuestCopy).not.toHaveBeenCalled();
});

it("does not replace another pending operation", async () => {
  const user = userEvent.setup();
  const onReload = vi.fn();

  readList.mockResolvedValue(null);
  beginGuestCopy.mockResolvedValue({ status: "other-operation" });

  render(<GuestTasksCopy userId="user-1" onReload={onReload} />);

  await user.click(screen.getByRole("button", { name: "Copy" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Another copy is pending"
  );
  expect(onReload).not.toHaveBeenCalled();
  expect(finishGuestCopy).not.toHaveBeenCalled();
});

it("does not reload if another tab copied while local work became unsettled", async () => {
  const user = userEvent.setup();
  const onReload = vi.fn();

  readList.mockResolvedValue(null);
  beginGuestCopy.mockResolvedValue({ status: "created" });
  finishGuestCopy.mockResolvedValue({ status: "copied", revision: 1 });
  hasUnsettledWorkspace
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);

  render(<GuestTasksCopy userId="user-1" onReload={onReload} />);

  await user.click(screen.getByRole("button", { name: "Copy" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The copy completed in another tab"
  );
  expect(finishGuestCopy).toHaveBeenCalledWith(
    {
      operationId: "11111111-1111-4111-8111-111111111111",
      accountKey: "account:user-1",
      guestRevision: 7,
      accountRevision: null,
      selectedIds: [2],
    },
    { preserveCopied: true }
  );
  expect(onReload).not.toHaveBeenCalled();
});

it("includes explicit recopy permission in the request", async () => {
  const user = userEvent.setup();
  readList.mockResolvedValue({ revision: 4 });
  beginGuestCopy.mockResolvedValue({ status: "created" });

  render(<GuestTasksCopy userId="user-1" onReload={vi.fn()} />);

  await user.click(screen.getByRole("button", { name: "Copy again" }));

  expect(beginGuestCopy).toHaveBeenCalledWith({
    operationId: "11111111-1111-4111-8111-111111111111",
    accountKey: "account:user-1",
    guestRevision: 7,
    accountRevision: 4,
    selectedIds: [2],
    recopyIds: [2],
  });
});
