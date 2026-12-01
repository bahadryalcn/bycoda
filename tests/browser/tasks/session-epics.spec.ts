import { expect, test } from "@playwright/test";

const fixture = "/tests/browser/tasks/session-epics.html";

for (const width of [1280, 800, 420])
  test(`shows every open epic without overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 600 });
    await page.goto(fixture);
    await expect(page.getByRole("button", { name: "Open Work board", exact: true })).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Cancel epic", exact: true })).toHaveCount(2);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });

test("keeps the last result, which can only be opened", async ({ page }) => {
  await page.goto(`${fixture}?statuses=done,cancelled`);
  await expect(page.getByText("Rebuild the shop checkout with a shorter form")).toBeVisible();
  await expect(page.getByText("Update the shop catalog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cancel epic", exact: true })).toHaveCount(0);
});

test("shows nothing without epics", async ({ page }) => {
  await page.goto(`${fixture}?statuses=`);
  await expect(page.getByTestId("strip")).toBeEmpty();
});

test("asks before it cancels an epic", async ({ page }) => {
  await page.goto(`${fixture}?statuses=running`);
  const cancel = page.getByRole("button", { name: "Cancel epic", exact: true });
  await cancel.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText(/Its running tasks are stopped; their branches stay/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText(/Its running tasks are stopped/)).toHaveCount(0);
  await expect(cancel).toBeVisible();
});
