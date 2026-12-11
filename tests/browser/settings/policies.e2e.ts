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
    const dialog = page.getByRole("dialog", { name: "Legal" });
    const policies = dialog.locator(".policies-settings");
    const documents = policies.getByRole("button", { name: /^Policy documents: /, exact: false });
    await expect(documents).toContainText("Privacy policy");
    await expect(policies.locator("article")).toContainText(
      "What bycoda collects, and what it does not",
    );
    await documents.click();
    await expect(page.getByRole("option")).toHaveCount(4);
    await page.getByRole("option", { name: "Software license (MIT)", exact: true }).click();
    await expect(documents).toContainText("Software license (MIT)");
    await expect(policies.locator("article")).toContainText("MIT License");
    await policies.locator("article").scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `temp/verification/2026-10-18-settings-layout/policies-${theme}-${width}.png`,
    });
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
  await expect(page.getByRole("dialog", { name: "Legal" })).toHaveCount(0);
  await page.getByRole("button", { name: "Open: Third-party services and data controls" }).click();
  await expect(
    page.getByRole("dialog", { name: "Legal" }).locator(".policy-document"),
  ).toContainText("Third-party");
});
