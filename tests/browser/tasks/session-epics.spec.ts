import { expect, test, type Page } from "@playwright/test";

const fixture = "/tests/browser/tasks/session-epics.html";

async function openEpicBoard(page: Page, query: string) {
  await page.goto("/tests/browser/tasks/tasks.html?boardControls&" + query);
  await page
    .locator("header.task-board-toolbar")
    .getByRole("button", { name: "Filter", exact: true })
    .click();
  await page.getByRole("button", { name: /^Project:/ }).click();
  await page.getByRole("option", { name: "All projects", exact: true }).click();
  await page.keyboard.press("Escape");
}

for (const width of [800, 1280])
  test(`wraps an unbroken plan title in both layouts at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openEpicBoard(page, "longEpicPlan");
    for (const layout of ["List", "Board"]) {
      await page.getByRole("radio", { name: layout + " view", exact: true }).check();
      const epic = page.locator("[data-epic-status]").first();
      await expect(epic).toBeVisible();
      if (!(await epic.locator("details[open]").count()))
        await epic.locator("summary").first().click();
      const title = epic.getByText(/^RefactorVeryLongUnbrokenIdentifierSegment/);
      await expect(title).toBeVisible();
      expect(
        await title.evaluate(
          (node) =>
            node.scrollWidth <= node.clientWidth + 1 &&
            node.getBoundingClientRect().right <=
              node.closest("li")!.getBoundingClientRect().right + 1,
        ),
      ).toBe(true);
    }
  });

test("keeps final review actions inside a narrow board card with child tasks", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openEpicBoard(page, "finalFailure&epicTasks");
  await page.getByRole("radio", { name: "Board view", exact: true }).check();
  const card = page.locator(".epic-card").first();
  const recheck = card.getByRole("button", { name: "Recheck final acceptance" });
  await expect(recheck).toBeVisible();
  const cardBounds = (await card.boundingBox())!;
  for (const button of [card.getByRole("button", { name: "Open final review" }), recheck]) {
    const bounds = (await button.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(cardBounds.x);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(cardBounds.x + cardBounds.width);
  }
  await expect(
    card.getByText("The integrated user flow still needs verification.", { exact: true }),
  ).toHaveCount(1);
  await recheck.click();
  await expect(card).toContainText("Queued");
});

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
