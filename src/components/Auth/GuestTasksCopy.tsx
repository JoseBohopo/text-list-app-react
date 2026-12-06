import { useEffect, useRef, useState } from "react";
import { accountListKey, readList } from "../../store/indexedDbStorage";
import { beginGuestCopy, finishGuestCopy } from "../../store/guestCopyPending";
import { hasUnsettledWorkspace } from "../../store/useListStore";
import { GuestTasksImport } from "./GuestTasksImport";
import type { CopyGuestTasksRequest } from "../../store/guestCopyRequest";

interface GuestTasksCopyProps {
  readonly userId: string;
  readonly onReload: () => void;
}

export function GuestTasksCopy({ userId, onReload }: GuestTasksCopyProps) {
  const [isCopying, setIsCopying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(false);
  const running = useRef(false);

  useEffect(() => {
    active.current = true;

    return () => {
      active.current = false;
    };
  }, []);

  async function cancelUnsettledCopy(request: CopyGuestTasksRequest) {
    const finished = await finishGuestCopy(request, { preserveCopied: true });

    if (!active.current) return;

    setError(
      finished.status === "copied"
        ? "The copy completed in another tab. Save your changes and reload to see it."
        : "Wait until your changes are saved before copying."
    );
  }

  async function prepareCopy(
    guestRevision: number,
    ids: number[],
    recopyIds: number[]
  ) {
    if (running.current) return;

    running.current = true;
    setIsCopying(true);
    setError(null);

    try {
      if (hasUnsettledWorkspace()) {
        setError("Wait until your changes are saved before copying.");
        return;
      }

      const accountKey = accountListKey(userId);
      const account = await readList(accountKey);

      if (!active.current) return;

      if (hasUnsettledWorkspace()) {
        setError("Wait until your changes are saved before copying.");
        return;
      }

      const request = {
        operationId: crypto.randomUUID(),
        accountKey,
        guestRevision,
        accountRevision: account?.revision ?? null,
        selectedIds: ids,
        ...(recopyIds.length > 0 ? { recopyIds } : {}),
      };

      const result = await beginGuestCopy(request);

      if (!active.current) return;

      if (result.status === "other-operation") {
        setError(
          "Another copy is pending. Save your changes, then reload to review it."
        );
        return;
      }

      if (result.status !== "created" && result.status !== "existing") {
        throw new Error("Copy operation ID already used");
      }

      if (hasUnsettledWorkspace()) {
        await cancelUnsettledCopy(request);
        return;
      }

      onReload();
    } catch (error_) {
      console.error("Could not prepare guest task copy.", error_);

      if (active.current) {
        setError(
          "Could not prepare the copy. A request may be pending; save your changes and reload to review it."
        );
      }
    } finally {
      running.current = false;
      if (active.current) setIsCopying(false);
    }
  }

  return (
    <GuestTasksImport
      isCopying={isCopying}
      error={error}
      userId={userId}
      onCopy={(revision, ids, recopyIds) =>
        void prepareCopy(revision, ids, recopyIds)
      }
      onCancel={() => setError(null)}
    />
  );
}
