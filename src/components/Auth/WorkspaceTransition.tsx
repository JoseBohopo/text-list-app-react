import { useState } from "react";
import type { PersistenceStatus } from "../../store/usePersistenceStatus";
import type { Item } from "../../store/types/useListStore.types";
import { Button } from "../ui/Button/Button";
import { WorkspaceRecovery } from "./WorkspaceRecovery";

interface WorkspaceTransitionProps {
  readonly status: PersistenceStatus;
  readonly pendingWrites: number;
  readonly items: readonly Item[];
  readonly canContinue: () => boolean;
  readonly onContinue: () => void;
  readonly canDiscard: () => boolean;
}

export function WorkspaceTransition({
  status,
  pendingWrites,
  items,
  canContinue,
  onContinue,
  canDiscard,
}: WorkspaceTransitionProps) {
  const [waiting, setWaiting] = useState(false);

  if (status !== "ok") {
    return (
      <>
        <WorkspaceRecovery items={items} />

        {pendingWrites > 0 && <output>Saving changes...</output>}

        <Button
          type="button"
          disabled={pendingWrites > 0}
          onClick={() => {
            if (!canDiscard()) {
              setWaiting(true);
              return;
            }

            if (
              !window.confirm("Discard unsaved changes in this tab and reload?")
            ) {
              return;
            }

            if (!canDiscard()) {
              setWaiting(true);
              return;
            }

            onContinue();
          }}
        >
          Discard unsaved changes and reload
        </Button>

        {waiting && (
          <output>Saving is still in progress. Please try again.</output>
        )}
      </>
    );
  }

  return (
    <section>
      <h2>Account changed</h2>

      {pendingWrites > 0 && <output>Saving changes...</output>}

      <Button
        type="button"
        disabled={pendingWrites > 0}
        onClick={() => {
          if (!canContinue()) {
            setWaiting(true);
            return;
          }

          onContinue();
        }}
      >
        Continue
      </Button>

      {waiting && (
        <output>Tasks are still synchronizing. Please try again.</output>
      )}
    </section>
  );
}
