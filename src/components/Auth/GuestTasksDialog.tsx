import { useEffect, useId, useRef, useState } from "react";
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
  readonly onCopy: (ids: number[], recopyIds: number[]) => void;
  readonly copiedIdentities?: readonly string[];
}

export function GuestTasksDialog({
  items,
  triggerRef,
  isCopying,
  error,
  onCancel,
  onCopy,
  copiedIdentities = [],
}: GuestTasksDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const searchId = useId();
  const copiedListId = useId();
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [search, setSearch] = useState("");
  const [showCopied, setShowCopied] = useState(false);
  const [expandedTaskIds, setExpandedTaskIds] = useState<Set<number>>(
    () => new Set()
  );

  const copiedSet = new Set(copiedIdentities);
  const isPreviouslyCopied = (item: Item) =>
    item.taskIdentity !== undefined && copiedSet.has(item.taskIdentity);

  const query = search.trim().toLocaleLowerCase();
  const visibleItems = items.filter((item) =>
    item.text.toLocaleLowerCase().includes(query)
  );
  const visibleIds = new Set(visibleItems.map((item) => item.id));
  const availableItems = visibleItems.filter(
    (item) => !isPreviouslyCopied(item)
  );
  const copiedItems = visibleItems.filter(isPreviouslyCopied);
  const selectedItems = items.filter((item) => selectedIds.has(item.id));
  const hiddenSelectedCount = selectedItems.filter(
    (item) => !visibleIds.has(item.id)
  ).length;
  const selectedCopiedCount = selectedItems.filter(isPreviouslyCopied).length;
  const allVisibleSelected =
    availableItems.length > 0 &&
    availableItems.every((item) => selectedIds.has(item.id));

  function renderTask(item: Item) {
    const isLong = item.text.length > 100;
    const isExpanded = expandedTaskIds.has(item.id);
    const textId = `${titleId}-task-${item.id}`;
    const action = isExpanded ? "Show less" : "Show more";

    return (
      <li key={item.id} className={styles.taskRow}>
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
          <span className={styles.taskContent}>
            <span
              id={textId}
              className={`${styles.taskText} ${
                isLong && !isExpanded ? styles.taskTextCollapsed : ""
              }`}
            >
              {item.text}
            </span>
            <span className={styles.taskMeta}>
              <span>{item.completed ? "Completed" : "Pending"}</span>
            </span>
          </span>
        </label>

        {isLong && (
          <button
            type="button"
            className={styles.showMore}
            disabled={isCopying}
            aria-expanded={isExpanded}
            aria-controls={textId}
            aria-label={`${action}: ${item.text}`}
            onClick={() => {
              setExpandedTaskIds((previous) => {
                const next = new Set(previous);
                if (next.has(item.id)) next.delete(item.id);
                else next.add(item.id);
                return next;
              });
            }}
          >
            {action}
          </button>
        )}
      </li>
    );
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    const trigger = triggerRef.current;
    if (!dialog) return;

    dialog.showModal();

    if (searchRef.current && !searchRef.current.disabled) {
      searchRef.current.focus();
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

        const controls = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            "input:not(:disabled), button:not(:disabled)"
          )
        ).filter((control) => !control.closest("[hidden]"));
        const first = controls[0];
        const last = controls.at(-1);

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
        remain in guest mode on this device. Some older copies may not be
        marked.
      </p>

      <label className={styles.selectAll} htmlFor={searchId}>
        Search guest tasks
        <input
          id={searchId}
          ref={searchRef}
          type="search"
          value={search}
          disabled={isCopying}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>

      <output
        className={hiddenSelectedCount > 0 ? styles.filterWarning : undefined}
      >
        {hiddenSelectedCount > 0 && (
          <>
            <strong>Warning:</strong> {hiddenSelectedCount} selected outside
            filter. They will still be copied.
          </>
        )}
      </output>

      <div className={styles.taskList}>
        {items.length === 0 && <p>No guest tasks available.</p>}
        {items.length > 0 && visibleItems.length === 0 && (
          <p>No guest tasks match your search.</p>
        )}

        {availableItems.length > 0 && (
          <section aria-label="Other guest tasks" className={styles.group}>
            <div className={styles.groupHeader}>
              <h3>Other guest tasks</h3>
              <Button
                type="button"
                variant="secondary"
                disabled={isCopying}
                onClick={() => {
                  setSelectedIds((previous) => {
                    const next = new Set(previous);
                    for (const item of availableItems) {
                      if (allVisibleSelected) next.delete(item.id);
                      else next.add(item.id);
                    }
                    return next;
                  });
                }}
              >
                {allVisibleSelected ? "Clear visible" : "Select visible"}
              </Button>
            </div>
            <ul>{availableItems.map(renderTask)}</ul>
          </section>
        )}

        {items.some(isPreviouslyCopied) && (
          <section
            className={`${styles.group} ${styles.copiedGroup}`}
            aria-label="Previously copied tasks"
          >
            <Button
              type="button"
              variant="secondary"
              className={styles.copiedToggle}
              disabled={isCopying}
              aria-expanded={showCopied}
              aria-controls={copiedListId}
              onClick={() => setShowCopied((previous) => !previous)}
            >
              <span>
                Previously copied ({copiedItems.length}
                {query ? " matching" : ""})
                {selectedCopiedCount > 0 &&
                  ` - ${selectedCopiedCount} selected`}
              </span>
              <span aria-hidden="true">{showCopied ? "▾" : "▸"}</span>
            </Button>

            <div id={copiedListId} hidden={!showCopied}>
              <p className={styles.copiedInfo}>
                Copying these tasks again creates new copies.
              </p>
              {query && copiedItems.length === 0 && (
                <p>No previously copied tasks match your search.</p>
              )}
              <ul>{copiedItems.map(renderTask)}</ul>
            </div>
          </section>
        )}
      </div>

      <output className="sr-only">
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
          onClick={() =>
            onCopy(
              selectedItems.map((item) => item.id),
              selectedItems.filter(isPreviouslyCopied).map((item) => item.id)
            )
          }
        >
          Copy {selectedItems.length}{" "}
          {selectedItems.length === 1 ? "task" : "tasks"}
        </Button>
      </div>
    </dialog>,
    document.body
  );
}
