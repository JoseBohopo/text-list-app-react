import { expect, test, type Page } from "@playwright/test";
import { addTask, seedStoredList } from "../helpers";

const OUTPUT = "docs/screenshots";

const tasks = [
  {
    text: "Finish quarterly report",
    category: "work",
    priority: "high",
    dueDate: "2024-03-01",
    completed: false,
  },
  {
    text: "Book dentist appointment",
    category: "health",
    priority: "medium",
    dueDate: "2030-06-10",
    completed: false,
  },
  {
    text: "Buy groceries for the week",
    category: "shopping",
    priority: "medium",
    completed: false,
  },
  {
    text: "Call mom",
    category: "personal",
    priority: "low",
    completed: false,
  },
  {
    text: "Review open pull requests",
    category: "work",
    priority: "high",
    completed: true,
  },
];

function buildSavedState() {
  const items = tasks.map((task, index) => ({
    id: index + 1,
    selected: false,
    createdAt: new Date(Date.UTC(2024, 0, 1, 0, 0, index)).toISOString(),
    ...(task.completed
      ? { completedAt: new Date(Date.UTC(2024, 0, 2)).toISOString() }
      : {}),
    ...task,
  }));

  return JSON.stringify({
    state: {
      items,
      focusedIndex: -1,
      history: [],
      filters: { search: "", showCompleted: true },
    },
    version: 0,
  });
}

async function seed(page: Page) {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "No items yet" })
  ).toBeVisible();
  await seedStoredList(page, buildSavedState());
}

async function shoot(page: Page, name: string) {
  await expect(page.getByRole("main")).toBeVisible();
  await page.screenshot({
    path: `${OUTPUT}/${name}.png`,
    animations: "disabled",
  });
}

test.describe("light theme", () => {
  test.use({ colorScheme: "light" });

  test("empty state", async ({ page }) => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "No items yet" })
    ).toBeVisible();
    await shoot(page, "empty-light");
  });

  test("filters", async ({ page }) => {
    await seed(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Filters" }).click();
    await page
      .getByRole("combobox", { name: "Filter by priority" })
      .selectOption("high");
    await page
      .getByRole("combobox", { name: "Filter by category" })
      .selectOption("work");
    await expect(page.getByRole("group", { name: "Filters" })).toBeVisible();
    await shoot(page, "filters");
  });

  test("cross-tab sync", async ({ page }) => {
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

    await expect(
      page.getByRole("button", { name: "Select Shared task", exact: true })
    ).toBeVisible();

    const firstView = await page.screenshot({ animations: "disabled" });
    const secondView = await secondTab.screenshot({ animations: "disabled" });
    const evidence = await page.context().newPage();

    await evidence.setContent(`
  <style>
    body { font: 16px system-ui; margin: 24px; }
    main { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
    figure { margin: 0; }
    figcaption { font-weight: 600; margin-bottom: 8px; }
    img { display: block; width: 100%; }
  </style>
  <main>
    <figure>
      <figcaption>Pestaña 1</figcaption>
      <img alt="Lista en la primera pestaña"
        src="data:image/png;base64,${firstView.toString("base64")}">
    </figure>
    <figure>
      <figcaption>Pestaña 2</figcaption>
      <img alt="Lista sincronizada en la segunda pestaña"
        src="data:image/png;base64,${secondView.toString("base64")}">
    </figure>
  </main>
`);

    await shoot(evidence, "cross-tab-sync");
  });
});

test.describe("dark theme", () => {
  test.use({ colorScheme: "dark" });

  test("task list", async ({ page }) => {
    await seed(page);
    await page.goto("/");
    await expect(page.getByRole("listitem")).toHaveCount(tasks.length);
    await shoot(page, "list-dark");
  });

  test("add dialog", async ({ page }) => {
    await seed(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Add item", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("textbox", { name: "Item name" })
      .fill("Plan the weekend trip");
    await shoot(page, "add-dialog-dark");
  });
});

test.describe("mobile", () => {
  test.use({
    colorScheme: "light",
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });

  test("task list", async ({ page }) => {
    await seed(page);
    await page.goto("/");
    await expect(page.getByRole("listitem")).toHaveCount(tasks.length);
    await shoot(page, "mobile");
  });

  test("swipe action on mobile", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Element.prototype, "setPointerCapture", {
        configurable: true,
        value: () => {},
      });
    });

    await seed(page);
    await page.goto("/");

    const task = page.getByRole("button", {
      name: "Select Finish quarterly report",
      exact: true,
    });
    const row = page.locator('[data-task-id="1"]');

    const pointer = {
      pointerId: 7,
      pointerType: "touch",
      isPrimary: true,
      clientY: 100,
      bubbles: true,
    };

    await task.dispatchEvent("pointerdown", {
      ...pointer,
      clientX: 200,
    });
    await row.dispatchEvent("pointermove", {
      ...pointer,
      clientX: 100,
    });

    await expect(row.locator('[data-action="delete"]')).toHaveText("Delete");
    await shoot(page, "swipe-delete-mobile");
  });
});
