import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { themeByWidth } from "../support/uiLayoutAssertions";

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`Windows quick composer settings ${theme} ${width}`, async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "platform", { get: () => "Win32" });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=keybindings&theme=${theme}&lang=en`,
    );
    await page
      .getByRole("searchbox", { name: "Filter keybindings", exact: true })
      .fill("Quick Composer");
    const recorder = page.getByRole("button", {
      name: "Change Quick composer shortcut",
      exact: true,
    });
    await expect(recorder).toContainText("Disabled");
    await page.getByRole("button", { name: "Enable", exact: true }).click();
    await expect(recorder).toContainText("Ctrl");
    await expect(recorder).toContainText("Space");
    mkdirSync("temp/verification/windows-quick-composer", { recursive: true });
    await page.screenshot({
      path: `temp/verification/windows-quick-composer/keybindings-${theme}-${width}.png`,
    });
    // Delete while recording turns the global shortcut off; it stays off after a reload.
    await recorder.click();
    await expect(recorder).toContainText("Record shortcut");
    await page.keyboard.press("Delete");
    await expect(page.getByRole("button", { name: "Enable", exact: true })).toBeVisible();
    await expect(recorder).not.toContainText("Space");
    await page.reload();
    await page
      .getByRole("searchbox", { name: "Filter keybindings", exact: true })
      .fill("Quick Composer");
    await expect(recorder).not.toContainText("Space");
    await page.getByRole("button", { name: "Enable", exact: true }).click();
    await expect(recorder).toContainText("Space");
  });
}

for (const [theme, width] of [
  ["light", 390],
  ["dark", 1280],
] as const) {
  test(`compact workspace settings: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=workspace&theme=${theme}&lang=en`,
    );
    const workspace = page.locator(".workspace-settings");
    const help = workspace.getByRole("button", {
      name: "About workspace tools",
      exact: true,
    });
    await help.click();
    const helpDialog = page.getByRole("dialog", {
      name: "About workspace tools",
      exact: true,
    });
    await expect(helpDialog).toBeVisible();
    await expect(
      helpDialog.getByText(
        "Controls navigation visibility. Hiding a tool does not stop work or change permissions.",
      ),
    ).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(helpDialog).toHaveCount(0);
    await expect(help).toBeFocused();
    // The page carries no inline explanatory paragraph about scope or saving.
    await expect(
      workspace.getByText("Applies across projects. Changes save automatically."),
    ).toHaveCount(0);

    // These switches must remain immediately reachable and independently persisted.
    for (const name of ["Workflows", "Inbox", "Notes", "Working agents", "Show excluded files"]) {
      const toggle = workspace.getByRole("switch", { name, exact: true });
      await expect(toggle).toBeVisible();
      const initial = await toggle.isChecked();
      await toggle.focus();
      await page.keyboard.press("Space");
      await expect(toggle).toBeChecked({ checked: !initial });
      await page.reload();
      await expect(toggle).toBeChecked({ checked: !initial });
    }
    // "Subagent view" offers a "Top bar" option too, so the radio is scoped to its own group.
    const fileTabsTopBar = workspace
      .getByRole("radiogroup", { name: "File tabs", exact: true })
      .getByRole("radio", { name: "Top bar", exact: true });
    await fileTabsTopBar.click();
    await page.reload();
    await expect(fileTabsTopBar).toBeChecked();
    await expect(workspace.locator("#setting-diff-view")).toHaveCount(0);

    await expect(workspace.locator("details, summary")).toHaveCount(0);
    await expect(
      workspace.getByRole("switch", { name: "Format on save", exact: true }),
    ).toBeVisible();
    expect(
      await workspace.evaluate(
        (root) =>
          [...root.querySelectorAll(".settings-row, .settings-row-control")].filter(
            (node) => node.scrollWidth > node.clientWidth + 1,
          ).length,
      ),
    ).toBe(0);
    await page.locator("[data-settings-scroller]").evaluate((node) => {
      node.scrollTop = 0;
    });
    mkdirSync("temp/verification/2026-10-18-workspace-settings", {
      recursive: true,
    });
    await page.screenshot({
      path: `temp/verification/2026-10-18-workspace-settings/${theme}-${width}.png`,
    });
  });
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 800] as const) {
    test(`experimentals settings defaults and services gating: ${theme} ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/settings/settings.html?section=experimental&theme=${theme}&lang=en`,
      );
      const panel = page.locator('[data-settings-section="experimental"]');
      await expect(panel).toBeVisible();
      await expect(
        panel.getByText(
          "Turn a feature on to show it in bycoda, then connect Inbox and messaging accounts under Services. Turning one off keeps saved accounts and data.",
        ),
      ).toBeVisible();
      for (const name of [
        "Social Media",
        "GitLab",
        "Azure DevOps",
        "Linear",
        "Email",
        "Slack",
        "Discord",
        "Microsoft Teams",
      ]) {
        const toggle = panel.getByRole("switch", { name, exact: true });
        await expect(toggle).toBeVisible();
        await expect(toggle).not.toBeChecked();
      }
      mkdirSync("temp/verification/experimental-features", { recursive: true });
      await page.screenshot({
        path: `temp/verification/experimental-features/experimentals-${theme}-${width}.png`,
      });
      await page.getByRole("tab", { name: "Services", exact: true }).click();
      const services = page.locator('[data-settings-section="integrations"]');
      await expect(services.locator('[data-service="github"]')).toBeVisible();
      await expect(services.locator('[data-service="jira"]')).toBeVisible();
      await expect(services.locator('[data-service="gitlab"]')).toHaveCount(0);
      await expect(services.locator('[data-service="email"]')).toHaveCount(0);

      await page.getByRole("tab", { name: "Experimental features", exact: true }).click();
      const gitlab = panel.getByRole("switch", { name: "GitLab", exact: true });
      await gitlab.click();
      await expect(gitlab).toBeChecked();
      await page.reload();
      await expect(panel.getByRole("switch", { name: "GitLab", exact: true })).toBeChecked();
      await page.getByRole("tab", { name: "Services", exact: true }).click();
      await expect(services.locator('[data-service="gitlab"]')).toBeVisible();
    });
  }
}
