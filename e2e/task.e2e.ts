import { expect, test } from "@playwright/test";
import { addTask, readStoredList } from "./helpers";
import { isValidPersistedState } from "../src/store/validatePersistedState";

test("adds a task and keeps it after reload", async ({ page }) => {
  await page.goto("/");

  await page.getByRole("button", { name: "Add item", exact: true }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: "Item name" }).fill("Browser test");
  await dialog.getByRole("button", { name: "Add item" }).click();

  const task = page.getByRole("button", {
    name: "Select Browser test",
    exact: true,
  });

  await expect(task).toBeVisible();
  await expect
    .poll(async () => {
      const saved = await readStoredList(page);
      if (saved === null) return false;

      const parsed: unknown = JSON.parse(saved);
      if (!isValidPersistedState(parsed)) {
        throw new Error("Invalid saved task data");
      }

      return parsed.state.items.some((item) => item.text === "Browser test");
    })
    .toBe(true);
  await page.reload();
  await expect(task).toBeVisible();
});

test("supports keyboard selection, completion and undo", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Add item", exact: true }).click();

  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("textbox", { name: "Item name" })
    .fill("Keyboard task");
  await dialog.getByRole("button", { name: "Add item" }).click();

  const task = page.getByRole("button", { name: "Select Keyboard task" });
  const complete = page.getByRole("button", { name: "Complete Keyboard task" });

  await task.focus();
  await task.press("Enter");
  await expect(task).toHaveAttribute("aria-pressed", "true");

  await complete.click();
  await expect(complete).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Undo last action" }).click();
  await expect(complete).toHaveAttribute("aria-pressed", "false");
  await expect(task).toHaveAttribute("aria-pressed", "true");
});

test("restores focus after closing the dialog and filters", async ({
  page,
}) => {
  await page.goto("/");

  const addButton = page.getByRole("button", { name: "Add item", exact: true });
  await addButton.click();

  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("textbox", { name: "Item name" })
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(addButton).toBeFocused();

  const filterButton = page.getByRole("button", { name: "Filters" });
  await filterButton.click();
  await expect(filterButton).toBeFocused();
  await expect(page.getByRole("group", { name: "Filters" })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByRole("group", { name: "Filters" })).not.toBeVisible();
  await expect(filterButton).toBeFocused();
});

test("restores undo history after reload", async ({ page }) => {
  await page.goto("/");

  await page.getByRole("button", { name: "Add item", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Item name" }).fill("Saved task");
  await dialog.getByRole("button", { name: "Add item" }).click();

  const complete = page.getByRole("button", { name: "Complete Saved task" });
  await complete.click();

  await expect
    .poll(async () => {
      const saved = await readStoredList(page);
      if (saved === null) return false;

      const parsed: unknown = JSON.parse(saved);
      if (!isValidPersistedState(parsed)) {
        throw new Error("Invalid saved task data");
      }

      return parsed.state.items.some(
        (item) => item.text === "Saved task" && item.completed
      );
    })
    .toBe(true);

  await page.reload();
  await expect(complete).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Undo last action" }).click();
  await expect(complete).toHaveAttribute("aria-pressed", "false");
});

test("keeps a task after reloading with a pending save", async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Add item", exact: true })
  ).toBeVisible();

  const coordinator = await page.context().newPage();
  await coordinator.goto("/");
  await expect(
    coordinator.getByRole("button", { name: "Add item", exact: true })
  ).toBeVisible();

  await coordinator.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("text-list-app", 1);

        open.onupgradeneeded = () => open.transaction?.abort();
        open.onerror = () => {
          reject(open.error ?? new Error("Could not open task database"));
        };

        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction("lists", "readwrite");
          let released = false;
          let started = false;

          window.addEventListener(
            "release-test-transaction",
            () => {
              released = true;
            },
            { once: true }
          );

          transaction.oncomplete = () => database.close();
          transaction.onabort = () => {
            database.close();
            reject(transaction.error ?? new Error("Transaction aborted"));
          };

          function keepAlive() {
            const request = transaction.objectStore("lists").get("listStore");

            request.onsuccess = () => {
              if (!started) {
                started = true;
                resolve();
              }

              if (!released) keepAlive();
            };
          }

          keepAlive();
        };
      })
  );

  const task = page.getByRole("button", {
    name: "Select Pending task",
    exact: true,
  });

  try {
    await addTask(page, "Pending task");
    await expect(task).toBeVisible();
    await expect(
      page.getByText("Saving changes...", { exact: true })
    ).toBeVisible();

    const dialogPromise = page.waitForEvent("dialog", { timeout: 5000 });
    const reloadPromise = page
      .evaluate(() => window.location.reload())
      .then(
        () => ({ error: null }),
        (error: unknown) => ({ error })
      );

    const dialog = await dialogPromise;
    const dialogType = dialog.type();
    await dialog.dismiss();

    const result = await reloadPromise;
    if (result.error !== null) {
      throw new Error("Reload attempt failed", { cause: result.error });
    }

    expect(dialogType).toBe("beforeunload");
    await expect(task).toBeVisible();
  } finally {
    await coordinator.evaluate(() => {
      window.dispatchEvent(new Event("release-test-transaction"));
    });
  }

  await expect
    .poll(async () => {
      const saved = await readStoredList(page);
      if (saved === null) return false;

      const parsed: unknown = JSON.parse(saved);
      if (!isValidPersistedState(parsed)) {
        throw new Error("Invalid saved task data");
      }

      return parsed.state.items.some((item) => item.text === "Pending task");
    })
    .toBe(true);

  await expect(
    page.getByText("Saving changes...", { exact: true })
  ).toBeHidden();

  await page.reload();
  await expect(task).toBeVisible();
});
