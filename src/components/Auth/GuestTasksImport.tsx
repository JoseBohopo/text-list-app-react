import { useEffect, useRef, useState } from "react";
import { readList } from "../../store/indexedDbStorage";
import type { Item } from "../../store/types/useListStore.types";
import { Button } from "../ui/Button/Button";
import { GuestTasksDialog } from "./GuestTasksDialog";
import { GuestTasksNotice } from "./GuestTasksNotice";

type GuestState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "empty" }
  | { status: "ready"; revision: number; items: readonly Item[] };

interface GuestTasksImportProps {
  readonly isCopying: boolean;
  readonly error: string | null;
  readonly onCopy: (revision: number, ids: number[]) => void;
  readonly onCancel: () => void;
}

export function GuestTasksImport({
  isCopying,
  error,
  onCopy,
  onCancel,
}: GuestTasksImportProps) {
  const [guest, setGuest] = useState<GuestState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [noticeHidden, setNoticeHidden] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let active = true;

    void readList()
      .then((record) => {
        if (!active) return;

        if (!record?.value || record.value.state.items.length === 0) {
          setGuest({ status: "empty" });
          return;
        }

        setGuest({
          status: "ready",
          revision: record.revision,
          items: record.value.state.items,
        });
      })
      .catch((error: unknown) => {
        if (!active) return;
        console.error("Could not load guest tasks.", error);
        setGuest({ status: "error" });
      });

    return () => {
      active = false;
    };
  }, [attempt]);

  if (guest.status === "loading") {
    return <output>Checking guest tasks...</output>;
  }

  if (guest.status === "error") {
    return (
      <section>
        <p role="alert">Could not load guest tasks.</p>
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
      <Button type="button" variant="secondary" onClick={() => setNoticeHidden(false)}>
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
          error={error}
          onCancel={() => {
            setDialogOpen(false);
            onCancel();
          }}
          onCopy={(ids) => onCopy(guest.revision, ids)}
        />
      )}
    </>
  );
}