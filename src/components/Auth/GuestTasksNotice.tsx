import type { Item } from "../../store/types/useListStore.types";
import { Button } from "../ui/Button/Button";
import styles from "./GuestTasksNotice.module.css";

interface GuestTasksNoticeProps {
  readonly items: readonly Item[];
  readonly onChoose: (trigger: HTMLButtonElement) => void;
  readonly onNotNow: () => void;
}

export function GuestTasksNotice({
  items,
  onChoose,
  onNotNow,
}: GuestTasksNoticeProps) {
  if (items.length === 0) return null;

  return (
    <section className={styles.notice} aria-labelledby="guest-tasks-title">
      <h2 id="guest-tasks-title">Guest tasks found</h2>
      <p>
        {items.length} {items.length === 1 ? "task" : "tasks"} found in guest
        mode on this device. Choose which to copy; the originals will stay here.
      </p>
      <div className={styles.actions}>
        <Button
          type="button"
          onClick={(event) => onChoose(event.currentTarget)}
        >
          Choose tasks
        </Button>
        <Button type="button" variant="secondary" onClick={onNotNow}>
          Not now
        </Button>
      </div>
    </section>
  );
}
