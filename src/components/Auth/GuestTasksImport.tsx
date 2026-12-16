import { useEffect, useRef, useState } from "react";
import { loadGuestTasksWithIdentities } from "../../store/guestTaskIdentities";
import type { Item } from "../../store/types/useListStore.types";
import { Button } from "../ui/Button/Button";
import { GuestTasksDialog } from "./GuestTasksDialog";
import { GuestTasksNotice } from "./GuestTasksNotice";
import { accountListKey } from "../../store/indexedDbStorage";
import { readGuestCopyHistory } from "../../store/guestTaskCopyStorage";

type GuestState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "empty" }
  | {
      status: "ready";
      revision: number;
      items: readonly Item[];
      copiedIdentities: readonly string[];
    };

interface GuestTasksImportProps {
  readonly isCopying: boolean;
  readonly error: string | null;
  readonly onCopy: (
    revision: number,
    ids: number[],
    recopyIds: number[]
  ) => void;
  readonly onCancel: () => void;
  readonly userId: string;
}

export function GuestTasksImport({
  isCopying,
  error,
  onCopy,
  onCancel,
  userId,
}: GuestTasksImportProps) {
  const [guest, setGuest] = useState<GuestState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [noticeHidden, setNoticeHidden] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let active = true;

    async function load() {
      try {
        const record = await loadGuestTasksWithIdentities();
        if (!active) return;

        if (!record?.value || record.value.state.items.length === 0) {
          setGuest({ status: "empty" });
          return;
        }

        const copiedIdentities = await readGuestCopyHistory(
          accountListKey(userId)
        );
        if (!active) return;

        setGuest({
          status: "ready",
          revision: record.revision,
          items: record.value.state.items,
          copiedIdentities,
        });
      } catch (error: unknown) {
        if (!active) return;
        console.error("Could not load guest tasks or copy history.", error);
        setGuest({ status: "error" });
      }
    }

    void load();

    return () => {
      active = false;
    };
  }, [attempt, userId]);

  if (guest.status === "loading") {
    return <output>Checking guest tasks...</output>;
  }

  if (guest.status === "error") {
    return (
      <section>
        <p role="alert">Could not load guest tasks or copy history.</p>
        <Button
          type="button"
          onClick={() => {
            setGuest({ status: "loading" });
            setAttempt((previous) => previous + 1);
          }}
        >
          Retry
        </Button>
      </section>
    );
  }

  if (guest.status === "empty") return null;

  if (noticeHidden) {
    return (
      <Button
        type="button"
        variant="secondary"
        onClick={() => setNoticeHidden(false)}
      >
        Show guest tasks
      </Button>
    );
  }

  return (
    <>
      <GuestTasksNotice
        items={guest.items}
        onChoose={(trigger) => {
          triggerRef.current = trigger;
          setDialogOpen(true);
        }}
        onNotNow={() => setNoticeHidden(true)}
      />

      {dialogOpen && (
        <GuestTasksDialog
          items={guest.items}
          triggerRef={triggerRef}
          isCopying={isCopying}
          copiedIdentities={guest.copiedIdentities}
          error={error}
          onCancel={() => {
            setDialogOpen(false);
            onCancel();
          }}
          onCopy={(ids, recopyIds) => onCopy(guest.revision, ids, recopyIds)}
        />
      )}
    </>
  );
}
