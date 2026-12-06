import { expect, it } from "vitest";
import { parseGuestCopyRequest } from "../guestCopyRequest";

const valid = {
  operationId: "operation-1",
  accountKey: "account:alice",
  guestRevision: 1,
  accountRevision: null,
  selectedIds: [1],
};

it("copies the selection so later changes do not alter the request", () => {
  const request = { ...valid, selectedIds: [1, 2] };
  const parsed = parseGuestCopyRequest(request);

  request.selectedIds.push(3);

  expect(parsed.selectedIds).toEqual([1, 2]);
});

it.each([
  { value: null, message: "Invalid copy operation" },
  {
    value: { ...valid, accountKey: "listStore" },
    message: "Invalid copy operation",
  },
  {
    value: { ...valid, guestRevision: 0 },
    message: "Invalid expected revision",
  },
  {
    value: { ...valid, accountRevision: -1 },
    message: "Invalid expected revision",
  },
  {
    value: { ...valid, selectedIds: [1, 1] },
    message: "Invalid task selection",
  },
  {
    value: { ...valid, selectedIds: ["1"] },
    message: "Invalid task selection",
  },
])("rejects invalid stored request data", ({ value, message }) => {
  expect(() => parseGuestCopyRequest(value)).toThrow(message);
});

it.each([{ recopyIds: [2] }, { recopyIds: [1, 1] }, { recopyIds: ["1"] }])(
  "rejects invalid recopy IDs",
  ({ recopyIds }) => {
    expect(() => parseGuestCopyRequest({ ...valid, recopyIds })).toThrow(
      "Invalid recopy selection"
    );
  }
);
