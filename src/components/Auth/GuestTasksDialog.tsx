import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { createPortal } from "react-dom";
import type { Item } from "../../store/types/useListStore.types";
import { Button } from "../ui/Button/Button";
import styles from "./GuestTasksDialog.module.css";

interface GuestTasksDialogProps {
  readonly items: readonly Item[];
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly isCopying: boolean;
  readonly error: string | null;
  readonly onCancel: () => void;
  readonly onCopy: (ids: number[]) => void;
}

export function GuestTasksDialog({
  items,
  triggerRef,
  isCopying,
  error,
  onCancel,
  onCopy,
}: GuestTasksDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());

  const selectedItems = items.filter((item) => selectedIds.has(item.id));
  const allSelected = items.length > 0 && selectedItems.length === items.length;

  useLayoutEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate =
        selectedItems.length > 0 && !allSelected;
    }
  }, [selectedItems.length, allSelected]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const trigger = triggerRef.current;
    if (!dialog) return;

    dialog.showModal();

    if (selectAllRef.current && !selectAllRef.current.disabled) {
      selectAllRef.current.focus();
    } else {
      cancelRef.current?.focus();
    }

    return () => {
      if (dialog.open) dialog.close();
      if (trigger?.isConnected) trigger.focus();
    };
  }, [triggerRef]);

  return createPortal(
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={isCopying}
      onCancel={(event) => {
        event.preventDefault();
        if (!isCopying) onCancel();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;

        const controls = event.currentTarget.querySelectorAll<HTMLElement>(
          "input:not(:disabled), button:not(:disabled)"
        );
        const first = controls[0];
        const last = controls[controls.length - 1];

        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
    >
      <h2 id={titleId}>Choose tasks to copy</h2>
      <p id={descriptionId}>
        Select the guest tasks you want in your account. The originals will
        remain in guest mode on this device.
      </p>

      <label className={styles.selectAll}>
        <input
          ref={selectAllRef}
          type="checkbox"
          checked={allSelected}
          disabled={isCopying || items.length === 0}
          onChange={(event) => {
            setSelectedIds(
              event.target.checked
                ? new Set(items.map((item) => item.id))
                : new Set()
            );
          }}
        />
        <span>Select all</span>
      </label>

      {items.length === 0 ? (
        <p>No guest tasks available.</p>
      ) : (
        <ul className={styles.taskList}>
          {items.map((item) => (
            <li key={item.id}>
              <label className={styles.task}>
                <input
                  type="checkbox"
                  checked={selectedIds.has(item.id)}
                  disabled={isCopying}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setSelectedIds((previous) => {
                      const next = new Set(previous);
                      if (checked) next.add(item.id);
                      else next.delete(item.id);
                      return next;
                    });
                  }}
                />
                <span className={styles.taskText}>{item.text}</span>
                <span>{item.completed ? "Completed" : "Pending"}</span>
              </label>
            </li>
          ))}
        </ul>
      )}

      <output>
        {selectedItems.length} of {items.length} selected
      </output>

      {error && <p role="alert">{error}</p>}
      {isCopying && <output>Copying tasks...</output>}

      <div className={styles.actions}>
        <Button
          ref={cancelRef}
          type="button"
          variant="secondary"
          disabled={isCopying}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          type="button"
          disabled={isCopying || selectedItems.length === 0}
          onClick={() => onCopy(selectedItems.map((item) => item.id))}
        >
          Copy {selectedItems.length} tasks
        </Button>
      </div>
    </dialog>,
    document.body
  );
}
