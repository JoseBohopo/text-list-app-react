import { expect, type Page } from "@playwright/test";

interface TaskOptions {
  priority?: "low" | "medium" | "high";
  category?: "work" | "personal" | "shopping" | "health" | "other";
  dueDate?: string;
}

export async function addTask(
  page: Page,
  text: string,
  options: TaskOptions = {}
) {
  await page.getByRole("button", { name: "Add item", exact: true }).click();

  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Item name" }).fill(text);

  if (options.priority) {
    await dialog.getByLabel("Priority").selectOption(options.priority);
  }
  if (options.category) {
    await dialog.getByLabel("Category").selectOption(options.category);
  }
  if (options.dueDate) {
    await dialog.getByLabel("Due date (optional)").fill(options.dueDate);
  }

  await dialog.getByRole("button", { name: "Add item" }).click();
  await expect(dialog).toBeHidden();
}

export async function readStoredList(
  page: Page,
  key = "listStore"
): Promise<string | null> {
  return page.evaluate(async (listKey) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("text-list-app", 1);
      let blocked = false;

      request.onupgradeneeded = () => request.transaction?.abort();
      request.onblocked = () => {
        blocked = true;
        reject(new Error("Task database is blocked"));
      };
      request.onerror = () => {
        reject(request.error ?? new Error("Could not open task database"));
      };
      request.onsuccess = () => {
        if (blocked) {
          request.result.close();
          return;
        }
        resolve(request.result);
      };
    });

    try {
      const record = await new Promise<unknown>((resolve, reject) => {
        const transaction = database.transaction("lists", "readonly");
        const request: IDBRequest<unknown> = transaction
          .objectStore("lists")
          .get(listKey);

        let result: unknown;
        request.onsuccess = () => {
          result = request.result;
        };
        transaction.oncomplete = () => resolve(result);
        transaction.onabort = () => {
          reject(transaction.error ?? new Error("Task read aborted"));
        };
      });

      if (record === undefined) return null;

      if (
        typeof record !== "object" ||
        record === null ||
        !("value" in record)
      ) {
        throw new Error("Invalid task record");
      }

      if (record.value === null) return null;
      if (typeof record.value !== "string") {
        throw new TypeError("Invalid task record value");
      }

      return record.value;
    } finally {
      database.close();
    }
  }, key);
}

export async function seedStoredList(page: Page, value: string): Promise<void> {
  await page.evaluate(async (saved) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("text-list-app", 1);

      request.onupgradeneeded = () => request.transaction?.abort();
      request.onerror = () => {
        reject(request.error ?? new Error("Could not open task database"));
      };
      request.onsuccess = () => resolve(request.result);
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction("lists", "readwrite");
        transaction
          .objectStore("lists")
          .add({ revision: 1, value: saved }, "listStore");

        transaction.oncomplete = () => resolve();
        transaction.onabort = () => {
          reject(transaction.error ?? new Error("Task seed aborted"));
        };
      });
    } finally {
      database.close();
    }
  }, value);
}
