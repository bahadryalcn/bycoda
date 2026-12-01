import { expect, test } from "@playwright/test";

const fixture = "/tests/browser/tasks/session-epics.html";

for (const width of [1280, 800, 420])
  test(`shows every open epic without overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 600 });
    await page.goto(fixture);
    await expect(page.getByRole("button", { name: "Open epic", exact: true })).toHaveCount(2);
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

test("shows nothing without epics, also when they cannot be read", async ({ page }) => {
  for (const extra of ["", "&offline"]) {
    await page.goto(`${fixture}?statuses=${extra}`);
    await expect(page.getByTestId("strip")).toBeEmpty();
  }
});

test("opens exactly this epic", async ({ page }) => {
  await page.goto(fixture);
  await page.getByRole("button", { name: "Open epic", exact: true }).nth(1).click();
  await expect(page.locator("body")).toHaveAttribute("data-opened", "epic-1");
});

test("shows why an epic stopped and when its state may be old", async ({ page }) => {
  await page.goto(`${fixture}?statuses=blocked&offline`);
  await expect(page.getByText("The planner account needs a sign-in.")).toBeVisible();
  await expect(page.getByText("This computer's Host did not answer.")).toBeVisible();
});

test("keeps Cancel while tasks of a cancelled epic still run", async ({ page }) => {
  await page.goto(`${fixture}?statuses=cancelled&unstopped`);
  await expect(page.getByText("Some tasks did not stop. Cancel the epic again.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel epic", exact: true })).toBeVisible();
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
