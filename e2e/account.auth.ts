import { expect, test } from "@playwright/test";
import { addTask, readStoredList, seedStoredList } from "./helpers";

test("keeps guest and account tasks separate across reloads", async ({
  page,
}) => {
  const headers = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers":
      "apikey, authorization, content-type, x-client-info, x-supabase-api-version",
  };

  await page.route("https://auth.example.invalid/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;

    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers });
      return;
    }

    if (request.method() === "POST" && path === "/auth/v1/token") {
      const body: unknown = request.postDataJSON();

      expect(body).toMatchObject({
        email: "user@example.test",
        password: "example-password",
      });

      await route.fulfill({
        status: 200,
        headers,
        json: {
          access_token: "fake-access-token",
          refresh_token: "fake-refresh-token",
          token_type: "bearer",
          expires_in: 3600,
          user: {
            id: "user-1",
            email: "user@example.test",
            aud: "authenticated",
            app_metadata: {},
            user_metadata: {},
            created_at: "2026-01-01T00:00:00.000Z",
          },
        },
      });
      return;
    }

    if (request.method() === "POST" && path === "/auth/v1/logout") {
      await route.fulfill({ status: 204, headers });
      return;
    }

    await route.fulfill({
      status: 500,
      headers,
      json: { message: `Unexpected auth request: ${request.method()} ${path}` },
    });
  });

  await page.addInitScript(() => {
    const deleteMethod: unknown = Object.getOwnPropertyDescriptor(
      IDBObjectStore.prototype,
      "delete"
    )?.value;

    if (typeof deleteMethod !== "function") {
      throw new TypeError("IndexedDB delete method unavailable");
    }

    const originalDelete = deleteMethod as IDBObjectStore["delete"];
    IDBObjectStore.prototype.delete = function (
      this: IDBObjectStore,
      key: IDBValidKey | IDBKeyRange
    ) {
      if (
        key === "copy-pending:account:user-1" &&
        localStorage.getItem("test-fail-finalization") === "1"
      ) {
        localStorage.removeItem("test-fail-finalization");
        throw new Error("Simulated finalization failure");
      }

      return originalDelete.call(this, key);
    };
  });

  const longText = `Long legacy task ${"x".repeat(300)}`;

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "No items yet" })
  ).toBeVisible();

  await seedStoredList(
    page,
    JSON.stringify({
      state: {
        items: [
          {
            id: 1,
            text: longText,
            selected: false,
            priority: "medium",
            category: "other",
            completed: false,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        focusedIndex: -1,
        history: [],
        filters: { search: "", showCompleted: true },
      },
      version: 0,
    })
  );
  await page.reload();
  await addTask(page, "Guest task");
  await addTask(page, "Another guest task");

  await expect
    .poll(
      async () => (await readStoredList(page))?.includes("Guest task") ?? false
    )
    .toBe(true);

  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByLabel("Email").fill("user@example.test");
  await page.getByLabel("Password").fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  await expect(
    page.getByRole("heading", { name: "Account changed" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByText("Signed in as user@example.test")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Select Guest task" })
  ).toBeHidden();

  await addTask(page, "Account task");

  await expect
    .poll(
      async () =>
        (await readStoredList(page, "account:user-1"))?.includes(
          "Account task"
        ) ?? false
    )
    .toBe(true);

  await expect(page.getByText("Saving changes...")).toBeHidden();

  await page.getByRole("button", { name: "Choose tasks" }).click();

  const dialog = page.getByRole("dialog");
  const longTaskText = dialog.getByText(longText, { exact: true });

  await expect
    .poll(() =>
      longTaskText.evaluate(
        (element) => element.scrollHeight > element.clientHeight
      )
    )
    .toBe(true);

  await dialog
    .getByRole("button", { name: /^Show more: Long legacy task/ })
    .click();

  await expect
    .poll(() =>
      longTaskText.evaluate(
        (element) => element.scrollHeight <= element.clientHeight
      )
    )
    .toBe(true);

  await dialog
    .getByRole("button", { name: /^Show less: Long legacy task/ })
    .click();
  await dialog.getByRole("checkbox", { name: /Another guest task/ }).check();
  await dialog.getByRole("button", { name: "Copy 1 task" }).click();

  await expect(page.getByText("Guest tasks copied.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Select Another guest task" })
  ).toBeVisible();

  await page.getByRole("button", { name: "Choose tasks" }).click();

  const secondDialog = page.getByRole("dialog");
  await secondDialog
    .getByRole("searchbox", { name: "Search guest tasks" })
    .fill("guest task");
  const copiedTask = secondDialog.getByRole("checkbox", {
    name: /Another guest task/,
  });
  const availableTask = secondDialog.getByRole("checkbox", {
    name: /^Guest task/,
  });

  await expect(copiedTask).toBeHidden();

  await secondDialog.getByRole("button", { name: "Select visible" }).click();
  await expect(availableTask).toBeChecked();
  await secondDialog
    .getByRole("searchbox", { name: "Search guest tasks" })
    .fill("Another guest task");

  await expect(availableTask).toBeHidden();
  await expect(
    secondDialog.getByText(/1 selected outside filter/)
  ).toBeVisible();
  await expect(
    secondDialog.getByRole("button", { name: "Copy 1 task" })
  ).toBeEnabled();

  await secondDialog
    .getByRole("button", { name: /^Previously copied/ })
    .click();

  await expect(copiedTask).toBeEnabled();
  await expect(copiedTask).not.toBeChecked();
  await expect(
    secondDialog.getByText("Copying these tasks again creates new copies.")
  ).toBeVisible();

  await page.evaluate(() => {
    localStorage.setItem("test-fail-finalization", "1");
  });

  await secondDialog.getByRole("button", { name: "Copy 1 task" }).click();

  await expect(page.getByRole("alert")).toContainText(
    "Could not finish copying"
  );
  expect(await readStoredList(page, "account:user-1")).toContain("Guest task");

  await page.getByRole("button", { name: "Retry" }).click();

  await expect(page.getByText("Guest tasks copied.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Select Guest task", exact: true })
  ).toHaveCount(1);

  await page.reload();

  await expect(
    page.getByRole("button", { name: "Select Another guest task" })
  ).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Select Account task" })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Select Guest task" })
  ).toBeVisible();

  await page.getByRole("button", { name: "Choose tasks" }).click();

  const recopyDialog = page.getByRole("dialog");
  const recopyTask = recopyDialog.getByRole("checkbox", {
    name: /Another guest task/,
  });

  await expect(recopyTask).toBeHidden();

  await recopyDialog
    .getByRole("button", { name: /^Previously copied/ })
    .click();

  await expect(recopyTask).toBeEnabled();
  await expect(recopyTask).not.toBeChecked();
  await recopyTask.check();
  await recopyDialog.getByRole("button", { name: "Copy 1 task" }).click();

  await expect(page.getByText("Guest tasks copied.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Select Another guest task", exact: true })
  ).toHaveCount(2);

  await page.reload();

  await expect(
    page.getByRole("button", { name: "Select Another guest task", exact: true })
  ).toHaveCount(2);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(
    page.getByRole("heading", { name: "Account changed" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(
    page.getByRole("button", { name: "Select Guest task" })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Select Account task" })
  ).toBeHidden();

  await expect(
    page.getByRole("button", { name: "Select Another guest task" })
  ).toBeVisible();

  expect(await readStoredList(page)).toContain("Another guest task");
  expect(await readStoredList(page, "account:user-1")).toContain(
    "Another guest task"
  );

  expect(await readStoredList(page)).toContain("Guest task");
  expect(await readStoredList(page, "account:user-1")).toContain(
    "Account task"
  );
});
