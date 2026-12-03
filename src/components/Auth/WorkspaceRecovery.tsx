import { useId } from "react";
import type { Item } from "../../store/types/useListStore.types";

interface WorkspaceRecoveryProps {
  readonly items: readonly Item[];
}

export function WorkspaceRecovery({ items }: WorkspaceRecoveryProps) {
  const fieldId = useId();

  return (
    <section aria-labelledby={`${fieldId}-title`}>
      <h2 id={`${fieldId}-title`}>Could not switch accounts safely</h2>
      <p>
        Changes in this tab may not be saved. Copy these tasks before reloading.
        Previously saved tasks may not be shown if loading failed.
      </p>
      <label htmlFor={fieldId}>Tasks currently in this tab:</label>
      <textarea
        id={fieldId}
        value={JSON.stringify(items, null, 2)}
        readOnly
        rows={8}
      />
    </section>
  );
}
