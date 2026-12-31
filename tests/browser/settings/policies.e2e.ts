import { expect, test } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";

for (const { theme, width } of themeByWidth([390, 1440], "dark")) {
  test(`policies reader ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=policies&theme=${theme}&lang=en`,
    );
    await expect(page.locator(".policies-settings")).toHaveCount(0);
    await page.getByRole("button", { name: "Open: Privacy policy", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Privacy policy" });
    const policies = dialog.locator(".policies-settings");
    await expect(
      policies.getByRole("button", { name: /^Policy documents: /, exact: false }),
    ).toHaveCount(0);
    await expect(policies.locator("article")).toContainText(
      "What bycoda collects, and what it does not",
    );
    await policies.locator("article").scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `temp/verification/2026-10-18-settings-layout/policies-${theme}-${width}.png`,
    });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "Open: Software license (MIT)", exact: true }).click();
    const licenseDialog = page.getByRole("dialog", { name: "Software license (MIT)" });
    await expect(licenseDialog.locator("article")).toContainText("MIT License");
  });
}

test("policy search lands on the document row, which opens the reader dialog", async ({ page }) => {
  await page.goto("/tests/browser/settings/settings.html?section=general&theme=dark&lang=en");
  await page.getByRole("button", { name: "Search settings", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Search settings", exact: true })
    .fill("Third-party services and data controls");
  await page.getByRole("option").first().click();
  await expect(page.locator("#setting-third-party-data")).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Third-party services and data controls" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Open: Third-party services and data controls" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Third-party services and data controls" })
      .locator(".policy-document"),
  ).toContainText("Third-party");
});
