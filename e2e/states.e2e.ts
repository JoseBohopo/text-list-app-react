import { expect, test } from "@playwright/test";
import { addTask } from "./helpers";

test("the list screen changes after each action", async ({ page }) => {
  const undo = page.getByRole("button", { name: "Undo last action" });
  const remove = page.getByRole("button", { name: "Delete selected tasks" });
  const selectAll = page.getByRole("checkbox", {
    name: "Select all filtered tasks",
  });
  const emptyTitle = page.getByRole("heading", { name: "No tasks yet" });
  const item = page.getByRole("listitem").filter({ hasText: "State task" });

  await page.goto("/");

  // Initial state
  await expect(emptyTitle).toBeVisible();
  await expect(undo).toBeDisabled();
  await expect(remove).toBeDisabled();
  await expect(selectAll).toBeDisabled();

  // After adding a task
  await addTask(page, "State task");
  await expect(emptyTitle).toBeHidden();
  await expect(item).toContainText("Pending");
  await expect(undo).toBeEnabled();
  await expect(remove).toBeDisabled();
  await expect(selectAll).toBeEnabled();
  await expect(selectAll).not.toBeChecked();

  // After selecting it
  await page.getByRole("button", { name: "Select State task" }).click();
  await expect(
    page.getByRole("button", { name: "Select State task" })
  ).toHaveAttribute("aria-pressed", "true");
  await expect(remove).toBeEnabled();
  await expect(selectAll).toBeChecked();

  // After completing it
  await page
    .getByRole("button", { name: "Pending: State task. Mark as completed" })
    .click();
  await expect(item).toContainText("Completed");

  // After deleting it
  await remove.click();
  await expect(emptyTitle).toBeVisible();
  await expect(remove).toBeDisabled();
  await expect(undo).toBeEnabled();

  // After undoing the deletion
  await undo.click();
  await expect(emptyTitle).toBeHidden();
  await expect(item).toContainText("Completed");
  await expect(remove).toBeEnabled();
});

test("applies the saved dark theme before the app loads", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("theme", "dark");
  });

  await page.route("**/*.js", (route) => route.abort());
  await page.goto("/");

  await expect(page.locator("#root")).toBeEmpty();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("body")).toHaveCSS(
    "background-color",
    "rgb(15, 23, 42)"
  );
});

for (const scenario of [
  {
    name: "saved light theme overrides dark system preference",
    savedTheme: "light",
    expectedTheme: "light",
    background: "rgb(255, 255, 255)",
  },
  {
    name: "dark system preference applies without a saved theme",
    savedTheme: null,
    expectedTheme: "dark",
    background: "rgb(15, 23, 42)",
  },
] as const) {
  test(scenario.name, async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });

    await page.addInitScript((savedTheme) => {
      if (savedTheme === null) {
        localStorage.removeItem("theme");
      } else {
        localStorage.setItem("theme", savedTheme);
      }
    }, scenario.savedTheme);

    await page.route("**/*.js", (route) => route.abort());
    await page.goto("/");

    await expect(page.locator("#root")).toBeEmpty();
    await expect(page.locator("html")).toHaveAttribute(
      "data-theme",
      scenario.expectedTheme
    );
    await expect(page.locator("body")).toHaveCSS(
      "background-color",
      scenario.background
    );
  });
}
