import {
  LIST_STORE,
  openListDatabase,
  parseListValue,
  storedListOrNull,
  type ListKey,
} from "./indexedDbStorage";
import { prepareAccountIdentityMigration } from "./accountTaskIdentities";
import { checkpointKey } from "./syncCheckpoint";
import { isRecord } from "./validation";

type MigrationResult = {
  status: "migrated" | "already-migrated";
  noticePending: boolean;
};

function backupKey(accountKey: ListKey): string {
  return `identity-migration-backup:${accountKey}`;
}

function readBackup(value: unknown): {
  migratedRevision: number | null;
  noticePending: boolean;
} {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !("original" in value) ||
    typeof value.noticePending !== "boolean"
  ) {
    throw new Error("Invalid identity migration backup");
  }

  const original =
    value.original === null ? null : storedListOrNull(value.original);

  if (value.original !== null && original === null) {
    throw new Error("Invalid identity migration backup");
  }

  const originalList = original ? parseListValue(original.value) : null;
  const revisionIncrement = originalList === null ? 0 : 1;
  const migratedRevision =
    original === null ? null : original.revision + revisionIncrement;
  if (
    (migratedRevision !== null && !Number.isSafeInteger(migratedRevision)) ||
    value.migratedRevision !== migratedRevision ||
    (value.noticePending && !originalList?.state.history.length)
  ) {
    throw new Error("Invalid identity migration backup");
  }

  return { migratedRevision, noticePending: value.noticePending };
}

function planIdentityMigration(
  storedValue: unknown,
  backupValue: unknown,
  checkpointValue: unknown
) {
  const stored = storedListOrNull(storedValue);
  const list = stored ? parseListValue(stored.value) : null;

  if (backupValue !== undefined) {
    const backup = readBackup(backupValue);

    if (
      backup.migratedRevision !== null &&
      (!stored || stored.revision < backup.migratedRevision)
    ) {
      throw new Error("Migrated account list is missing or outdated");
    }

    return {
      status: "already-migrated" as const,
      noticePending: backup.noticePending,
    };
  }

  if (checkpointValue !== undefined) {
    throw new Error("Cannot migrate an already synchronized account");
  }

  const noticePending = (list?.state.history.length ?? 0) > 0;
  const revisionIncrement = list === null ? 0 : 1;
  const migratedRevision =
    stored === null ? null : stored.revision + revisionIncrement;

  if (migratedRevision !== null && !Number.isSafeInteger(migratedRevision)) {
    throw new Error("List revision limit reached");
  }

  const migratedList =
    list !== null && migratedRevision !== null
      ? {
          revision: migratedRevision,
          value: JSON.stringify(prepareAccountIdentityMigration(list)),
        }
      : null;

  return {
    status: "ready" as const,
    backup: {
      version: 1,
      original: stored,
      migratedRevision,
      noticePending,
    },
    migratedList,
  };
}

export async function migrateAccountIdentities(
  accountKey: ListKey
): Promise<MigrationResult> {
  const syncKey = checkpointKey(accountKey);
  const originalKey = backupKey(accountKey);
  const database = await openListDatabase();

  try {
    return await new Promise<MigrationResult>((resolve, reject) => {
      const transaction = database.transaction(LIST_STORE, "readwrite");
      const store = transaction.objectStore(LIST_STORE);

      const listRequest: IDBRequest<unknown> = store.get(accountKey);
      const backupRequest: IDBRequest<unknown> = store.get(originalKey);
      const checkpointRequest: IDBRequest<unknown> = store.get(syncKey);

      let result: MigrationResult | undefined;
      let failure: Error | undefined;

      checkpointRequest.onsuccess = () => {
        try {
          const plan = planIdentityMigration(
            listRequest.result,
            backupRequest.result,
            checkpointRequest.result
          );

          if (plan.status === "already-migrated") {
            result = plan;
            return;
          }

          store.put(plan.backup, originalKey);

          if (plan.migratedList !== null) {
            store.put(plan.migratedList, accountKey);
          }

          result = {
            status: "migrated",
            noticePending: plan.backup.noticePending,
          };
        } catch (error) {
          failure =
            error instanceof Error
              ? error
              : new Error("Identity migration failed", { cause: error });
          transaction.abort();
        }
      };

      transaction.oncomplete = () => {
        if (result === undefined) {
          reject(new Error("Identity migration completed without a result"));
          return;
        }

        resolve(result);
      };

      transaction.onabort = () => {
        reject(
          failure ??
            transaction.error ??
            new Error("Identity migration aborted")
        );
      };
    });
  } finally {
    database.close();
  }
}
