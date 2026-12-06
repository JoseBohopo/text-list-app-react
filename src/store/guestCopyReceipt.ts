import type { CopyGuestTasksRequest } from "./guestCopyRequest";

export function guestCopyReceiptKey(operationId: string): string {
  return `copy-receipt:${operationId}`;
}

export function guestCopySignature(request: CopyGuestTasksRequest): string {
  return JSON.stringify([
    request.accountKey,
    request.guestRevision,
    request.accountRevision,
    request.selectedIds,
    ...(request.recopyIds?.length ? [request.recopyIds] : []),
  ]);
}

export function parseGuestCopyReceipt(
  value: unknown,
  request: CopyGuestTasksRequest
): { status: "copied"; revision: number } | { status: "cancelled" } {
  if (
    typeof value !== "object" ||
    value === null ||
    !("signature" in value) ||
    typeof value.signature !== "string"
  ) {
    throw new Error("Invalid copy receipt");
  }

  if (value.signature !== guestCopySignature(request)) {
    throw new Error("Copy operation ID already used");
  }

  if ("cancelled" in value) {
    if (value.cancelled !== true || "revision" in value) {
      throw new Error("Invalid copy receipt");
    }

    return { status: "cancelled" };
  }

  if (
    !("revision" in value) ||
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1
  ) {
    throw new Error("Invalid copy receipt");
  }

  return { status: "copied", revision: value.revision };
}
