import type { Ref } from "react";
import styles from "../App.module.css";
import { Button } from "./ui/Button/Button";

interface AppHeaderProps {
  readonly addButtonRef?: Ref<HTMLButtonElement>;
  readonly onAdd?: (trigger: HTMLButtonElement) => void;
}

export function AppHeader({ addButtonRef, onAdd }: AppHeaderProps) {
  return (
    <header className={styles.header}>
      <div className={styles.headerText}>
        <h1 id="main-title">Stay Organized</h1>
        <p id="main-desc">
          Capture your ideas and tasks in one place. Simple, fast, and
          distraction-free.
        </p>
      </div>
      <Button
        ref={addButtonRef}
        id="addBtn"
        type="button"
        aria-haspopup="dialog"
        disabled={!onAdd}
        onClick={(event) => onAdd?.(event.currentTarget)}
      >
        Add task
      </Button>
    </header>
  );
}
