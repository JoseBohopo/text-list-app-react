import { expect, test } from "@playwright/test";
import { addTask, readStoredList } from "./helpers";
import { isValidPersistedState } from "../src/store/validatePersistedState";

test("syncs task changes between tabs", async ({ page }) => {
  await page.goto("/");

  const secondTab = await page.context().newPage();
  await secondTab.goto("/");

  await expect(
    secondTab.getByRole("heading", { name: "No tasks yet" })
  ).toBeVisible();

  await addTask(page, "Shared task");

  await expect(
    secondTab.getByRole("button", {
      name: "Select Shared task",
      exact: true,
    })
  ).toBeVisible();

  await secondTab.getByRole("button", { name: "Undo last action" }).click();

  await expect(
    page.getByRole("heading", { name: "No tasks yet" })
  ).toBeVisible();
});

test("does not overwrite newer data when a tab is stale", async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "No tasks yet" })
  ).toBeVisible();

  const staleTab = await page.context().newPage();

  await staleTab.addInitScript(() => {
    const NativeBroadcastChannel = window.BroadcastChannel;

    window.BroadcastChannel = class extends NativeBroadcastChannel {
      constructor(name: string) {
        super(name);

        if (name === "text-list-app") {
          this.addEventListener("message", (event) => {
            event.stopImmediatePropagation();
          });
        }
      }
    };

    window.addEventListener(
      "focus",
      (event) => {
        event.stopImmediatePropagation();
      },
      true
    );

    document.addEventListener(
      "visibilitychange",
      (event) => {
        event.stopImmediatePropagation();
      },
      true
    );
  });

  await staleTab.goto("/");
  await expect(
    staleTab.getByRole("heading", { name: "No tasks yet" })
  ).toBeVisible();

  await addTask(page, "Saved from first tab");

  await expect
    .poll(async () => {
      const saved = await readStoredList(page);
      return saved?.includes("Saved from first tab") ?? false;
    })
    .toBe(true);

  await addTask(staleTab, "Unsaved from stale tab");

  await expect(staleTab.getByRole("alert")).toContainText(
    "Changes in this tab are not saved"
  );
  await expect(
    staleTab.getByRole("button", {
      name: "Select Unsaved from stale tab",
      exact: true,
    })
  ).toBeVisible();

  await staleTab
    .getByRole("textbox", { name: "Search tasks" })
    .fill("no match");

  await expect(
    staleTab.getByRole("button", {
      name: "Select Unsaved from stale tab",
      exact: true,
    })
  ).toBeHidden();

  await expect(
    staleTab.getByLabel("Copy this tab's complete task list before reloading:")
  ).toHaveValue(/"text": "Unsaved from stale tab"/);

  const saved = await readStoredList(page);
  expect(saved).toContain("Saved from first tab");
  expect(saved).not.toContain("Unsaved from stale tab");

  await staleTab
    .getByRole("button", { name: "Discard local changes and reload" })
    .click();

  await expect(
    staleTab.getByRole("button", {
      name: "Select Saved from first tab",
      exact: true,
    })
  ).toBeVisible();

  await expect(
    staleTab.getByRole("button", {
      name: "Select Unsaved from stale tab",
      exact: true,
    })
  ).toBeHidden();
});

test("protects simultaneous changes from two tabs", async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "No tasks yet" })
  ).toBeVisible();

  const secondTab = await page.context().newPage();
  await secondTab.goto("/");
  await expect(
    secondTab.getByRole("heading", { name: "No tasks yet" })
  ).toBeVisible();

  const coordinator = await page.context().newPage();
  await coordinator.goto("/");
  await expect(
    coordinator.getByRole("heading", { name: "No tasks yet" })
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

  try {
    await Promise.all([
      addTask(page, "First change"),
      addTask(secondTab, "Second change"),
    ]);

    await expect(
      page.getByRole("button", { name: "Select First change", exact: true })
    ).toBeVisible();

    await expect(
      secondTab.getByRole("button", {
        name: "Select Second change",
        exact: true,
      })
    ).toBeVisible();

    await expect(
      page.getByText("Saving changes...", { exact: true })
    ).toBeVisible();

    await expect(
      secondTab.getByText("Saving changes...", { exact: true })
    ).toBeVisible();
  } finally {
    await coordinator.evaluate(() => {
      window.dispatchEvent(new Event("release-test-transaction"));
    });
  }

  const conflictMessage = "Changes in this tab are not saved";

  await expect
    .poll(async () => {
      const alerts = await Promise.all([
        page
          .getByRole("alert")
          .filter({ hasText: conflictMessage })
          .isVisible(),
        secondTab
          .getByRole("alert")
          .filter({ hasText: conflictMessage })
          .isVisible(),
      ]);

      return alerts.filter(Boolean).length;
    })
    .toBe(1);

  const firstHasConflict = await page
    .getByRole("alert")
    .filter({ hasText: conflictMessage })
    .isVisible();

  const conflictedTab = firstHasConflict ? page : secondTab;
  const unsavedTask = firstHasConflict ? "First change" : "Second change";
  const savedTask = firstHasConflict ? "Second change" : "First change";

  await expect(
    conflictedTab.getByRole("button", {
      name: `Select ${unsavedTask}`,
      exact: true,
    })
  ).toBeVisible();

  await expect(
    conflictedTab.getByLabel(
      "Copy this tab's complete task list before reloading:"
    )
  ).toHaveValue(new RegExp(unsavedTask));

  const saved = await readStoredList(page);
  expect(saved).toContain(savedTask);
  expect(saved).not.toContain(unsavedTask);
});

test("preserves an edit draft when another tab changes the task", async ({
  page,
}) => {
  await page.goto("/");
  await addTask(page, "Shared task");

  await expect
    .poll(async () => (await readStoredList(page))?.includes("Shared task"))
    .toBe(true);

  const secondTab = await page.context().newPage();
  await secondTab.goto("/");

  await page.getByRole("button", { name: "Edit Shared task" }).click();
  const firstDialog = page.getByRole("dialog");
  await firstDialog.getByLabel("Item name").fill("My draft");

  await secondTab.getByRole("button", { name: "Edit Shared task" }).click();
  const secondDialog = secondTab.getByRole("dialog");
  await secondDialog.getByLabel("Item name").fill("Changed elsewhere");
  await secondDialog.getByRole("button", { name: "Save changes" }).click();

  await expect(
    page.locator("li[data-task-id]").filter({ hasText: "Changed elsewhere" })
  ).toHaveCount(1);

  await firstDialog.getByRole("button", { name: "Save changes" }).click();

  await expect(firstDialog.getByRole("alert")).toContainText(
    "This task changed or was deleted"
  );
  await expect(firstDialog.getByLabel("Item name")).toHaveValue("My draft");

  expect(await readStoredList(page)).toContain("Changed elsewhere");
  expect(await readStoredList(page)).not.toContain("My draft");
});

test("preserves an edit draft when another tab deletes the last task", async ({
  page,
}) => {
  await page.goto("/");
  await addTask(page, "Shared task");

  await expect
    .poll(async () => (await readStoredList(page))?.includes("Shared task"))
    .toBe(true);

  const secondTab = await page.context().newPage();
  await secondTab.goto("/");

  await page.getByRole("button", { name: "Edit Shared task" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Item name").fill("My draft");

  await secondTab
    .getByRole("checkbox", { name: "Select Shared task for deletion" })
    .check();
  await secondTab
    .getByRole("button", { name: "Delete selected tasks" })
    .click();

  await expect(page.getByText("No tasks yet")).toBeAttached();
  await expect(dialog.getByLabel("Item name")).toHaveValue("My draft");

  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "This task changed or was deleted"
  );
  await expect(dialog.getByLabel("Item name")).toHaveValue("My draft");
  await expect
    .poll(async () => {
      const saved = await readStoredList(page);
      if (saved === null) return null;

      const parsed: unknown = JSON.parse(saved);
      if (!isValidPersistedState(parsed)) {
        throw new Error("Invalid persisted list");
      }

      return parsed.state.items.map((item) => item.text);
    })
    .toEqual([]);
});
