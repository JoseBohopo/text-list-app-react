import type { ListKey } from "./indexedDbStorage";

export interface CopyGuestTasksRequest {
  operationId: string;
  accountKey: ListKey;
  guestRevision: number;
  accountRevision: number | null;
  selectedIds: readonly number[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function isAccountKey(value: unknown): value is `account:${string}` {
  return (
    typeof value === "string" &&
    value.startsWith("account:") &&
    value.slice("account:".length).trim().length > 0
  );
}

export function parseGuestCopyRequest(value: unknown): CopyGuestTasksRequest {
  if (!isRecord(value)) throw new Error("Invalid copy operation");

  const {
    operationId,
    accountKey,
    guestRevision,
    accountRevision,
    selectedIds,
  } = value;

  if (
    typeof operationId !== "string" ||
    !operationId.trim() ||
    operationId !== operationId.trim() ||
    !isAccountKey(accountKey)
  ) {
    throw new Error("Invalid copy operation");
  }

  if (
    !isPositiveInteger(guestRevision) ||
    (accountRevision !== null && !isPositiveInteger(accountRevision))
  ) {
    throw new Error("Invalid expected revision");
  }

  if (
    !Array.isArray(selectedIds) ||
    selectedIds.length === 0 ||
    !selectedIds.every(isPositiveInteger) ||
    new Set(selectedIds).size !== selectedIds.length
  ) {
    throw new Error("Invalid task selection");
  }

  return {
    operationId,
    accountKey,
    guestRevision,
    accountRevision,
    selectedIds: [...selectedIds],
  };
}

export function guestCopyPendingKey(accountKey: ListKey): string {
  if (!isAccountKey(accountKey)) {
    throw new Error("Invalid account for pending copy");
  }

  return `copy-pending:${accountKey}`;
}

export function sameGuestCopyRequest(
  a: CopyGuestTasksRequest,
  b: CopyGuestTasksRequest
): boolean {
  return (
    a.operationId === b.operationId &&
    a.accountKey === b.accountKey &&
    a.guestRevision === b.guestRevision &&
    a.accountRevision === b.accountRevision &&
    a.selectedIds.length === b.selectedIds.length &&
    a.selectedIds.every((id, index) => id === b.selectedIds[index])
  );
}