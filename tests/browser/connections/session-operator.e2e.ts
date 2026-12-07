import { expect, test } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";

const fixture = "/tests/browser/connections/session-operator.html";
const on = "Operator is on for this reply";

for (const { theme, width } of themeByWidth([1280, 800, 320]))
  test(`fits at ${width}px in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 400 });
    await page.goto(`${fixture}?theme=${theme}`);
    await expect(page.getByRole("status")).toHaveText(on);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });

test("turns off exactly this run with the keyboard, also after a reload", async ({ page }) => {
  await page.goto(fixture);
  await expect(page.getByRole("status")).toHaveText(on);
  await page.reload();
  const off = page.getByRole("button", { name: "Turn off Operator" });
  await off.focus();
  await page.keyboard.press("Enter");
  await expect(off).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText("");
  await expect(page.locator("body")).toHaveAttribute("data-ended", "run-1");
});

test("shows a grant that another client started, and not for another run", async ({ page }) => {
  await page.goto(`${fixture}?off`);
  await expect(page.getByRole("status")).toHaveText("");
  await page.getByRole("button", { name: "Start elsewhere" }).click();
  await expect(page.getByRole("status")).toHaveText(on, { timeout: 8_000 });
  await page.getByRole("button", { name: "Next run" }).click();
  await expect(page.getByRole("status")).toHaveText("");
  await expect(page.getByRole("button", { name: "Turn off Operator" })).toHaveCount(0);
  await page.getByRole("button", { name: "Finish run" }).click();
  await expect(page.getByTestId("control").getByRole("status")).toHaveCount(0);
});

test("keeps the control when turning it off fails", async ({ page }) => {
  await page.goto(`${fixture}?endFails`);
  const off = page.getByRole("button", { name: "Turn off Operator" });
  await off.click();
  await expect(page.getByText("Could not turn off Operator.")).toBeVisible();
  await expect(off).toBeEnabled();
  await expect(page.getByText(on)).toBeVisible();
});

test("says when the Host did not answer", async ({ page }) => {
  await page.goto(`${fixture}?readFails`);
  await expect(page.getByRole("status")).toHaveText("Could not check whether Operator is on");
});
