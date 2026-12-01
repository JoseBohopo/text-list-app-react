import { expect, test } from "@playwright/test";
import { addTask } from "./helpers";

test("syncs task changes between tabs", async ({ page }) => {
  await page.goto("/");

  const secondTab = await page.context().newPage();
  await secondTab.goto("/");

  await expect(
    secondTab.getByRole("heading", { name: "No items yet" })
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
    page.getByRole("heading", { name: "No items yet" })
  ).toBeVisible();
});

test("does not overwrite newer data when a tab is stale", async ({ page }) => {
  await page.goto("/");

  const staleTab = await page.context().newPage();

  await staleTab.addInitScript(() => {
    window.addEventListener(
      "storage",
      (event) => {
        if (event.key === "listStore") {
          event.stopImmediatePropagation();
        }
      },
      true
    );
  });

  await staleTab.goto("/");

  await addTask(page, "Saved from first tab");
  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem("listStore")?.includes("Saved from first tab")
      )
    )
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

  const saved = await page.evaluate(() => localStorage.getItem("listStore"));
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

  const secondTab = await page.context().newPage();
  const coordinator = await page.context().newPage();

  page.on("console", (message) => {
    if (message.text().startsWith("[sync-debug]")) {
      console.log("First tab:", message.text());
    }
  });

  secondTab.on("console", (message) => {
    if (message.text().startsWith("[sync-debug]")) {
      console.log("Second tab:", message.text());
    }
  });

  await secondTab.goto("/");
  await coordinator.goto("/");

  await coordinator.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        void navigator.locks
          .request("text-list-app:listStore", async () => {
            await new Promise<void>((release) => {
              window.addEventListener("release-test-lock", () => release(), {
                once: true,
              });
              resolve();
            });
          })
          .catch(reject);
      })
  );

  await Promise.all([
    addTask(page, "First change"),
    addTask(secondTab, "Second change"),
  ]);

  await expect(
    page.getByRole("button", { name: "Select First change", exact: true })
  ).toBeVisible();

  await expect(
    secondTab.getByRole("button", { name: "Select Second change", exact: true })
  ).toBeVisible();

  const locks = await coordinator.evaluate(async () => {
    const { held = [], pending = [] } = await navigator.locks.query();
    const name = "text-list-app:listStore";

    return {
      held: held.filter((lock) => lock.name === name).length,
      pending: pending.filter((lock) => lock.name === name).length,
    };
  });

  console.log("Locks before release:", locks);

  await coordinator.evaluate(() => {
    window.dispatchEvent(new Event("release-test-lock"));
  });

  try {
    await expect
      .poll(async () => {
        const alerts = await Promise.all([
          page.getByRole("alert").isVisible(),
          secondTab.getByRole("alert").isVisible(),
        ]);
        return alerts.filter(Boolean).length;
      })
      .toBe(1);
  } catch (error) {
    const tabs = await Promise.all(
      [page, secondTab].map(async (tab) => ({
        tasks: await tab.getByRole("listitem").allTextContents(),
        alerts: await tab.getByRole("alert").allTextContents(),
        stored: await tab.evaluate(() => localStorage.getItem("listStore")),
      }))
    );

    console.log("State after conflict check failed:", tabs);
    throw error;
  }

  const firstHasConflict = await page.getByRole("alert").isVisible();
  const conflictedTab = firstHasConflict ? page : secondTab;
  const unsavedTask = firstHasConflict ? "First change" : "Second change";
  const savedTask = firstHasConflict ? "Second change" : "First change";

  await expect(
    conflictedTab.getByLabel(
      "Copy this tab's complete task list before reloading:"
    )
  ).toHaveValue(new RegExp(unsavedTask));

  const saved = await page.evaluate(() => localStorage.getItem("listStore"));
  expect(saved).toContain(savedTask);
  expect(saved).not.toContain(unsavedTask);
});
