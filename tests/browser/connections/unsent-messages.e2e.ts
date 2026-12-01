import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";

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
