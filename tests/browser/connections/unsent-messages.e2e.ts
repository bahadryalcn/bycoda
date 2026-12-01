import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const URL = "/tests/browser/connections/unsent-messages.html";
const evidence = "temp/verification/release-0741-35";

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    test(`shows both refused messages with their reasons ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`${URL}?theme=${theme}`);
      const rows = page.getByRole("listitem").filter({
        has: page.getByRole("button", { name: "Try again", exact: true }),
      });
      await expect(rows).toHaveCount(2);
      await expect(rows.nth(0)).toContainText("This session is already running");
      await expect(rows.nth(0)).toContainText("This computer's Host is unavailable.");
      await expect(rows.nth(1)).toContainText("The shared queue changed.");
      mkdirSync(evidence, { recursive: true });
      await page.screenshot({ path: `${evidence}/unsent-${theme}-${width}.png` });
      await rows.nth(0).getByRole("button", { name: "Try again", exact: true }).click();
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText("Add a test for the shop cart");
      await rows.getByRole("button", { name: "Delete message", exact: true }).click();
      await expect(rows).toHaveCount(0);
    });

test("cannot try again while the machine is offline, but can delete", async ({ page }) => {
  await page.goto(`${URL}?offline=1`);
  await expect(page.getByRole("button", { name: "Try again" }).first()).toBeDisabled();
  await expect(page.getByRole("button", { name: "Delete message" }).first()).toBeEnabled();
});

test("offers only Use this copy for a message that may already have been sent", async ({
  page,
}) => {
  await page.goto(URL);
  const row = page.getByRole("listitem").filter({ hasText: "List the open shop orders" });
  await expect(row.getByRole("button", { name: "Try again", exact: true })).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Delete message", exact: true })).toHaveCount(0);
  await row.getByRole("button", { name: "Use this copy", exact: true }).click();
  await expect(row.getByRole("button", { name: "Try again", exact: true })).toBeEnabled();
  await expect(row.getByRole("button", { name: "Delete message", exact: true })).toBeEnabled();
});

const row = (page: Page, text: string) => page.getByRole("listitem").filter({ hasText: text });

test("waits for the check of an earlier attempt, only for that message", async ({ page }) => {
  await page.goto(`${URL}?state=checking`);
  const retry = (text: string) => row(page, text).getByRole("button", { name: "Try again" });
  await expect(retry("Check the shop totals")).toBeDisabled();
  await expect(retry("Add a test for the shop cart")).toBeEnabled();
});

test("a deleted chat blocks Try again, but not Delete", async ({ page }) => {
  await page.goto(`${URL}?state=blocked`);
  const first = row(page, "Check the shop totals");
  await expect(first.getByRole("button", { name: "Try again" })).toBeDisabled();
  await expect(first.getByRole("button", { name: "Delete message" })).toBeEnabled();
});

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    for (const state of ["command", "sending"])
      test(`a message without Try again ${state} ${theme} ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${URL}?theme=${theme}&state=${state}`);
        await expect(page.getByRole("listitem")).toHaveCount(1);
        await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
        const putBack = page.getByRole("button", { name: "Put in message box" });
        await expect(putBack).toHaveCount(state === "command" ? 1 : 0);
        if (state === "sending")
          await expect(page.getByRole("listitem")).toContainText("already being sent");
        mkdirSync(evidence, { recursive: true });
        await page.screenshot({ path: `${evidence}/unsent-${state}-${theme}-${width}.png` });
      });
