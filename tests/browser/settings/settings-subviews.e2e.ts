import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { THEMES, themeByWidth } from "../support/uiLayoutAssertions";

const accountsEvidence = "temp/verification/overnight-settings/accounts-defaults";
const accountsMatrix = process.env.BYCODA_ACCOUNTS_DEFAULTS_MATRIX
  ? THEMES.flatMap((theme) => [1280, 800].map((width) => ({ theme, width })))
  : themeByWidth([1280, 800]);

const oneClickEvidence = "temp/verification/wave4/accounts-defaults";

for (const { theme, width } of accountsMatrix) {
  test(`Antigravity profiles and defaults ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?providersFixture&agyAccounts&workFixture=empty&section=providers&theme=${theme}&lang=en`,
    );
    await page.getByRole("tab", { name: "Providers", exact: true }).click();
    const picker = page.locator(".provider-cli-select").getByRole("button");
    if (await picker.isVisible()) {
      await picker.click();
      await page.getByRole("option", { name: /^Antigravity/ }).click();
    } else {
      await page
        .locator(".provider-cli-selector")
        .getByRole("button", { name: /^Antigravity/ })
        .click();
    }
    const accounts = page.locator('[data-setting-id="provider-accounts"]:visible');
    const add = accounts.getByRole("button", { name: "Add account", exact: true });
    await expect(add).toBeVisible();
    await expect(accounts.locator('[data-settings-part="account"]:visible')).toHaveCount(2);
    const models = page.locator('[data-setting-id="enabled-models"]:visible');
    const lastModel = models.getByRole("switch", { name: /Gemini 4 Neon/ });
    await expect(lastModel).toBeChecked();
    await expect(lastModel).toBeDisabled();
    // The last model is in use. Only turning it off is unavailable.
    await expect(
      models.locator(".settings-row").filter({ hasText: "Gemini 4 Neon" }),
    ).toBeEnabled();
    const capture = async (name: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `temp/verification/agy-accounts/${name}-${theme}-${width}.png`,
      });
    };
    await capture("providers");
    // Both accounts have the same fixture failure. Its reason stays inspectable once.
    const details = accounts.getByRole("button", { name: "Details: Usage unavailable" });
    await expect(details).toHaveCount(1);
    await details.click();
    await expect(page.getByText("Antigravity usage requires the local host")).toBeVisible();
    await page.keyboard.press("Escape");
    await add.click();
    await expect(page.getByRole("dialog").last().getByRole("textbox").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("tab", { name: "Defaults", exact: true }).click();
    await page
      .getByRole("button", { name: /^Default provider/ })
      .first()
      .click();
    await page.getByRole("option", { name: /^Antigravity/ }).click();
    await expect(page.getByRole("button", { name: /^Default account/ }).first()).toContainText(
      "Studio Google",
    );
    await capture("defaults");
    await page.getByRole("tab", { name: "Providers", exact: true }).click();
    const leave = page.getByRole("dialog").last();
    await expect(leave.getByRole("button", { name: "Discard and leave" })).toBeVisible();
    await leave.getByRole("button", { name: "Keep editing" }).click();
    await expect(page.getByRole("button", { name: /^Default account/ }).first()).toContainText(
      "Studio Google",
    );
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await page.getByRole("tab", { name: "Automatic models", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Model priority" })).toBeVisible();
    await capture("automatic");
  });
}

for (const { theme, width } of accountsMatrix) {
  test(`Providers manages model and account defaults in place: ${theme} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?providersFixture&section=providers&theme=${theme}&lang=en`,
    );
    await page.getByRole("tab", { name: "Providers", exact: true }).click();
    const models = page.locator('[data-setting-id="enabled-models"]');
    const row = (name: string) =>
      models.locator('[data-settings-part="row"]').filter({
        has: page.getByRole("switch", { name: `Use ${name}`, exact: true }),
      });
    const picked = row("GPT-6.1 Terra");
    const off = row("GPT-6-Astra");
    await off.getByRole("switch").click();
    await expect(off.getByRole("button", { name: "Set as default", exact: true })).toHaveCount(0);
    await models.getByRole("radio", { name: "Enabled", exact: true }).click();
    await expect(off).toHaveCount(0);
    await picked.getByRole("button", { name: "Set as default", exact: true }).click();
    await expect(picked.getByRole("button", { name: "Default", exact: true })).toBeDisabled();
    await expect(models.getByRole("button", { name: "Default", exact: true })).toHaveCount(1);
    await models.screenshot({ path: `${oneClickEvidence}/providers-models-${theme}-${width}.png` });
    await models.getByRole("radio", { name: "All", exact: true }).click();
    await expect(off.getByRole("switch")).not.toBeChecked();
    await page.getByRole("tab", { name: "Defaults", exact: true }).click();
    await expect(page.getByRole("button", { name: /^Default model/ })).toContainText(
      "GPT-6.1 Terra",
    );

    await page.getByRole("tab", { name: "Providers", exact: true }).click();
    const picker = page.locator(".provider-cli-select").getByRole("button");
    if (await picker.isVisible()) {
      await picker.click();
      await page.getByRole("option", { name: /^Claude Code/ }).click();
    } else {
      await page
        .locator(".provider-cli-selector")
        .getByRole("button", { name: /^Claude Code,/ })
        .click();
    }
    const accounts = page.locator('[data-setting-id="provider-accounts"]:visible');
    const work = accounts
      .locator('[data-settings-part="account"]')
      .filter({ hasText: "Engineering workspace" });
    await expect(
      accounts.getByRole("button", { name: "Sign in to Previous workspace" }),
    ).toBeVisible();
    await work.getByRole("button", { name: "Make default: Engineering workspace" }).click();
    await expect(work.getByRole("button", { name: "Default account", exact: true })).toBeDisabled();
    await accounts.screenshot({
      path: `${oneClickEvidence}/providers-accounts-${theme}-${width}.png`,
    });
  });

  test(`Defaults keeps the save actions together: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?providersFixture&longNames&section=providers&theme=${theme}&lang=en`,
    );
    await page.getByRole("tab", { name: "Defaults", exact: true }).click();
    const provider = page.getByRole("button", { name: /^Default provider:/ });
    const accountName = page
      .getByRole("group", { name: "Provider and account", exact: true })
      .getByText("Personal account with a very long display name", { exact: true });
    const providerBox = (await provider.boundingBox())!;
    expect(providerBox.x + providerBox.width).toBeLessThanOrEqual(
      (await accountName.boundingBox())!.x,
    );
    const model = page.getByRole("button", { name: /^Default model/ });
    await model.click();
    await page.getByRole("option", { name: "GPT-6.1 Terra", exact: true }).click();
    const bar = page.locator('[data-settings-save-bar="models-defaults"]');
    const changes = bar.getByRole("button", { name: "1 unsaved change", exact: true });
    const discard = bar.getByRole("button", { name: "Discard", exact: true });
    const save = bar.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeEnabled();
    await page.screenshot({ path: `${oneClickEvidence}/defaults-${theme}-${width}.png` });
    const apply = bar.getByRole("button", { name: /^Apply to:/ });
    const saveBox = (await save.boundingBox())!;
    const applyBox = (await apply.boundingBox())!;
    const changesBox = (await changes.boundingBox())!;
    expect(saveBox.y).toBe((await discard.boundingBox())!.y);
    expect(applyBox.height).toBeLessThan(44);
    expect(changesBox.x + changesBox.width).toBeLessThanOrEqual(applyBox.x);
    if (width === 800) {
      expect(applyBox.y + applyBox.height).toBeLessThanOrEqual(saveBox.y);
    } else {
      expect(changesBox.y).toBe(saveBox.y);
    }
    await page.locator("[data-settings-scroller]").evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await page.screenshot({
      path: `${oneClickEvidence}/defaults-delegation-${theme}-${width}.png`,
    });
    await save.click();
    await expect(bar.getByRole("button", { name: "Saved to All projects" })).toBeVisible();
  });
}

test("Defaults hides the generic account label and avoids a misleading star for an unnamed single account", async ({
  page,
}) => {
  await page.goto(
    "/tests/browser/settings/settings.html?providersFixture&genericAccount&section=providers&lang=en",
  );
  await page.getByRole("tab", { name: "Defaults", exact: true }).click();
  const row = page.getByRole("group", { name: "Provider", exact: true });
  await expect(row.locator("svg.lucide-star")).toHaveCount(0);
  await expect(row.getByText("Default account", { exact: true })).toHaveCount(0);
});

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`direct MCP Hub management: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=mcp&mcp=1&mcpRemote&managedMcp&theme=${theme}`,
    );
    const settings = page.locator("#setting-mcp-servers");
    await settings.getByRole("radio", { name: "Project", exact: true }).click();
    await expect(settings.getByText("Office PC", { exact: true })).toBeVisible();
    await settings.getByRole("button", { name: "Add server", exact: true }).click();
    const add = page.getByRole("dialog", { name: "Add MCP server" });
    await expect(add.getByRole("button", { name: /^Provider:/ })).toHaveCount(0);
    await expect(add.getByRole("radio", { name: "Project", exact: true })).toBeChecked();
    await add.getByRole("textbox", { name: "Name", exact: true }).fill("catalog");
    await add
      .getByRole("textbox", { name: "Server URL", exact: true })
      .fill("https://mcp.example.test/server");
    const path = `temp/verification/mcp-hub-management/${theme}-${width}`;
    await page.screenshot({ path: `${path}-add.png` });
    await add.getByRole("button", { name: "Add server", exact: true }).click();
    // The added server opens its detail sheet by itself.
    const detail = page.getByRole("dialog", { name: "catalog", exact: true });
    await expect(detail.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
    await page.screenshot({ path: `${path}-detail.png` });
    await detail.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Server URL" })).toHaveValue(
      "https://mcp.example.test/server",
    );
    await page.getByRole("textbox", { name: "Server URL" }).fill("https://mcp.example.test/edited");
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    const enabled = detail.getByRole("switch", { name: "Enable catalog in Project" });
    await expect(enabled).toBeChecked();
    await enabled.click();
    await expect(enabled).not.toBeChecked();
    await detail.getByRole("button", { name: "Close" }).click();
    await expect(
      settings.getByRole("switch", { name: /^Enable catalog in Project/ }),
    ).not.toBeChecked();
    // The row opens the same sheet again, with the saved state.
    await settings.getByRole("button", { name: "Open catalog", exact: true }).click();
    await expect(enabled).not.toBeChecked();
    await detail.getByRole("button", { name: "Close" }).click();
    await expect(detail).toHaveCount(0);
    await settings.getByRole("radio", { name: "Global", exact: true }).click();
    await expect(settings.getByRole("button", { name: "Open catalog" })).toHaveCount(0);
  });
}

for (const theme of ["light", "dark"])
  test(`provider Update all icon uses button text color in ${theme} mode`, async ({ page }) => {
    await page.goto(
      `/tests/browser/settings/settings.html?providersFixture&section=providers&theme=${theme}&lang=en`,
    );
    await page.getByRole("tab", { name: "Providers", exact: true }).click();
    await expect(page.getByRole("button", { name: "Update", exact: true })).toBeVisible();
    const update = page.getByRole("button", { name: "Update all (1)", exact: true });
    await expect(update).toHaveCount(0);
    await page
      .locator(".provider-cli-selector")
      .getByRole("button", { name: /^Claude Code,/ })
      .click();
    const icon = update.locator("svg");
    await expect(icon).toBeVisible();
    await update.screenshot({ path: `temp/verification/provider-update-icon/${theme}.png` });
    const textColor = await update.evaluate((button) => getComputedStyle(button).color);
    await expect(icon).toHaveCSS("stroke", textColor);
  });

for (const width of [800, 1280]) {
  test(`provider picker retries refused writes at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      "/tests/browser/settings/settings.html?providersFixture&section=providers&lang=en",
    );
    await page.getByRole("tab", { name: "Providers", exact: true }).click();
    const toggle = page.getByRole("switch", { name: "Show Codex in the model picker" });
    await expect(toggle).toBeChecked();
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "bycoda.hiddenPickerProviders") {
          Storage.prototype.setItem = write;
          throw new Error("quota");
        }
        write.call(this, key, value);
      };
    });
    await toggle.click();
    await expect(toggle).toBeChecked();
    const error = page.getByRole("alert").filter({ hasText: "Codex: Could not save this change." });
    await expect(error).toBeVisible();
    await page.getByRole("tab", { name: "Defaults", exact: true }).click();
    await expect(error).toHaveCount(0);
    await page.getByRole("tab", { name: "Providers", exact: true }).click();
    await error.getByRole("button", { name: "Retry" }).click();
    await expect(toggle).not.toBeChecked();
    await expect(error).toHaveCount(0);
  });
}

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`provider account quota typography ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?providersFixture&providerQuotaFixture&section=providers&theme=${theme}&lang=en`,
    );
    await page
      .getByRole("tablist", { name: "Models", exact: true })
      .getByRole("tab", { name: "Providers", exact: true })
      .click();
    const picker = page.locator(".provider-cli-select").getByRole("button");
    if (await picker.isVisible()) {
      await picker.click();
      await page.getByRole("option", { name: /^Claude Code/ }).click();
    } else {
      await page
        .locator(".provider-cli-selector")
        .getByRole("button", { name: /^Claude Code,/ })
        .click();
    }

    const accounts = page.locator('[data-setting-id="provider-accounts"]:visible');
    const reset = accounts.locator(".provider-account-status").getByText(/^Resets in /);
    const remaining = accounts.getByText("8% left", { exact: true });
    await expect(reset).toBeVisible();
    await expect(remaining).toBeVisible();
    await accounts.screenshot({
      path: `temp/verification/provider-account-quota/${theme}-${width}.png`,
    });
    for (const detail of [reset, remaining]) {
      const row = detail.locator("xpath=ancestor::*[contains(@class, 'provider-account-row')]");
      const name = row.locator(".provider-account-name");
      const fontSize = (node: Element) => parseFloat(getComputedStyle(node).fontSize);
      expect(await detail.evaluate(fontSize)).toBeLessThanOrEqual(await name.evaluate(fontSize));
    }
    await expect(accounts.getByText(/Resets in /)).toHaveCount(1);
  });

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`OpenCode free models ${theme} ${width}`, async ({ page }) => {
    const output = "temp/verification/opencode-free-models";
    mkdirSync(output, { recursive: true });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?providersFixture&openCodePricing&section=providers&theme=${theme}&lang=en`,
    );
    await page
      .getByRole("tablist", { name: "Models", exact: true })
      .getByRole("tab", { name: "Providers", exact: true })
      .click();
    const picker = page.locator(".provider-cli-select").getByRole("button");
    if (await picker.isVisible()) {
      await picker.click();
      await page.getByRole("option", { name: /^OpenCode/ }).click();
    } else {
      await page
        .locator(".provider-cli-selector")
        .getByRole("button", { name: /^OpenCode(?:,|$)/ })
        .click();
    }
    const models = page.locator('[data-setting-id="enabled-models"]');
    const list = models.locator(".provider-models-list");
    await expect(list.getByText("Free", { exact: true })).toHaveCount(2);
    await expect(list.getByText("DeepSeek V4.1 Flash", { exact: true })).toBeVisible();
    await models.screenshot({ path: `${output}/${theme}-${width}.png` });
    const free = page.getByRole("button", { name: "Free", exact: true });
    const paidModel = list.getByRole("switch", { name: "Use DeepSeek V4.1 Flash", exact: true });
    const freeModel = list.getByRole("switch", { name: "Use Big Pickle", exact: true });
    await paidModel.click();
    await freeModel.click();
    await free.click();
    await expect(free).toHaveAttribute("aria-pressed", "true");
    await expect(list.getByText("Big Pickle", { exact: true })).toBeVisible();
    await expect(paidModel).toHaveCount(0);
    const enableFree = page.getByRole("button", { name: "Enable all free", exact: true });
    await expect(enableFree).toBeEnabled();
    await models.screenshot({ path: `${output}/${theme}-${width}-filtered.png` });
    await enableFree.click();
    await expect(freeModel).toBeChecked();
    await expect(enableFree).toBeDisabled();
    await free.click();
    await expect(free).toHaveAttribute("aria-pressed", "false");
    await expect(paidModel).toHaveAttribute("aria-checked", "false");
  });

for (const { theme, width } of accountsMatrix)
  test(`provider defaults scope ${theme} ${width}`, async ({ page }) => {
    mkdirSync(accountsEvidence, { recursive: true });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?providersFixture&section=providers&theme=${theme}&lang=en`,
    );
    await expect(page.locator(".settings-page-title")).toHaveText("Accounts and defaults");
    const tabs = page.getByRole("tablist", { name: "Models", exact: true });
    await expect(tabs.getByRole("tab")).toHaveText(["Providers", "Defaults", "Automatic models"]);
    await tabs.getByRole("tab", { name: "Defaults", exact: true }).click();
    await expect(tabs.getByRole("tab", { name: "Defaults", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(
      page
        .getByRole("tablist", { name: "Settings categories", exact: true })
        .getByRole("tab", { name: "Automatic models", exact: true }),
    ).toHaveCount(0);
    await expect(
      page
        .getByRole("tablist", { name: "Settings categories", exact: true })
        .getByRole("tab", { name: "Accounts and defaults", exact: true }),
    ).toHaveCount(1);
    // The scope row sits above the defaults it governs: all projects, or one project.
    const scope = page.getByRole("button", { name: /^Where these settings apply:/ });
    await expect(scope).toHaveAccessibleName("Where these settings apply: All projects");
    await expect(scope).toBeInViewport();
    const capture = async (state: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `${accountsEvidence}/${state}-${theme}-${width}.png`,
      });
    };
    await capture("defaults");
    await expect(page.getByRole("button", { name: /^Provider defaults:/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Discard", exact: true })).toHaveCount(0);
    const scroller = page.locator("[data-settings-scroller]");
    await scroller.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await capture("defaults-delegation");
    await scroller.evaluate((node) => {
      node.scrollTop = 0;
    });
    await scope.click();
    await page.getByRole("option", { name: "Groups and projects", exact: true }).click();
    // Choosing Groups and projects opens the multi-select picker, which stays open until Done.
    const projects = page.getByRole("option");
    await expect(projects.first()).toBeVisible();
    await capture("default-scope");
    await projects.first().click();
    await expect(projects.first()).toHaveAttribute("aria-selected", "true");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(scope).toHaveAccessibleName("Where these settings apply: Groups and projects");
    // The trigger now names the chosen target and reopens the picker.
    await expect(
      scope.locator("xpath=../..").locator('button[aria-haspopup="dialog"]'),
    ).toBeVisible();
    await capture("project-scope");
    await scope.click();
    await page.getByRole("option", { name: "All projects", exact: true }).click();
    await expect(scope).toHaveAccessibleName("Where these settings apply: All projects");
    await tabs.getByRole("tab", { name: "Providers", exact: true }).click();
    await expect(scope).toHaveCount(0);
    await tabs.getByRole("tab", { name: "Defaults", exact: true }).click();
    await expect(scope).toHaveAccessibleName("Where these settings apply: All projects");
  });

for (const { theme, width } of accountsMatrix)
  test(`provider settings repair ${theme} ${width}`, async ({ page }) => {
    mkdirSync(accountsEvidence, { recursive: true });
    mkdirSync("temp/verification/providers-1114", { recursive: true });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?providersFixture&section=providers&theme=${theme}&lang=en`,
    );
    const categories = page.getByRole("tablist", { name: "Settings categories", exact: true });
    const providerTabs = page.getByRole("tablist", { name: "Models", exact: true });
    await expect(providerTabs.getByRole("tab")).toHaveCount(3);
    await providerTabs.getByRole("tab", { name: "Providers", exact: true }).click();
    await expect(categories.getByRole("tab", { name: "Usage & limits", exact: true })).toHaveCount(
      1,
    );
    const chooseCodex = async () => {
      const picker = page.locator(".provider-cli-select").getByRole("button");
      if (await picker.isVisible()) {
        await picker.click();
        await page.getByRole("option", { name: /^Codex/ }).click();
      } else {
        await page
          .locator(".provider-cli-selector")
          .getByRole("button", { name: /^Codex,/ })
          .click();
      }
    };
    await chooseCodex();
    const accounts = page.locator('[data-setting-id="provider-accounts"]');
    await expect(accounts.locator(".provider-account-name:visible").first()).toHaveText("Personal");
    const rail = page.locator(".provider-cli-selector");
    if (await rail.isVisible()) {
      expect(
        (await page.locator(".provider-cli-detail").boundingBox())!.height,
      ).toBeGreaterThanOrEqual((await rail.boundingBox())!.height);
      const row = rail
        .locator(".provider-cli-item")
        .filter({ has: page.getByRole("button", { name: /^Claude Code,/ }) });
      const toggle = row.getByRole("switch");
      const initial = await toggle.isChecked();
      await toggle.hover();
      await expect
        .poll(() => row.evaluate((node) => getComputedStyle(node).backgroundImage))
        .not.toBe("none");
      const outer = await row.boundingBox();
      const control = await toggle.boundingBox();
      expect(control!.x + control!.width).toBeLessThanOrEqual(outer!.x + outer!.width);
      await toggle.click();
      await expect(toggle).toBeChecked({ checked: !initial });
      await expect(rail.getByRole("button", { name: /^Codex,/ })).toHaveAttribute(
        "aria-current",
        "true",
      );
      await toggle.click();
      await expect(toggle).toBeChecked({ checked: initial });
    }
    const capture = async (surface: string, directory = accountsEvidence) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `${directory}/${surface}-${theme}-${width}.png`,
      });
    };
    await capture("accounts");
    await accounts.getByRole("button", { name: "Add account", exact: true }).click();
    const accountDialog = page.getByRole("dialog", { name: "Add account", exact: true });
    const draft = accountDialog.getByRole("textbox", { name: "Account name", exact: true });
    await expect(draft).toBeVisible();
    await capture("add-account");
    await draft.fill("Retained provider draft");
    // Exercise a programmatic settings navigation while the modal owns pointer and keyboard focus.
    await page
      .locator('[role="tab"]')
      .filter({ hasText: /^Usage & limits$/ })
      .evaluate((tab: HTMLElement) => tab.click());
    await expect(accountDialog).toHaveCount(0);
    await expect(page.locator(".settings-page-title")).toHaveText("Usage & limits");
    await expect(providerTabs).toBeHidden();
    await expect(page.getByRole("region", { name: "Active time", exact: true })).toBeVisible();
    await capture("usage", "temp/verification/providers-1114");
    await page
      .getByRole("tablist", { name: "Usage views", exact: true })
      .getByRole("tab", { name: "Limits", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Provider account limits", exact: true }),
    ).toBeVisible();
    await capture("usage-limits", "temp/verification/providers-1114");
    await page.locator("[data-settings-scroller]").evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await capture("usage-bottom", "temp/verification/providers-1114");
    await categories.getByRole("tab", { name: "Accounts and defaults", exact: true }).click();
    await expect(draft).toHaveValue("Retained provider draft");
    await accountDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    // Bulk CLI actions and the catalog share the Providers tab; decision models have their own page.
    for (const [tab, surface] of [
      ["CLI", "cli"],
      ["Catalog", "catalog"],
    ]) {
      await page
        .locator(tab === "CLI" ? "#setting-harness-updates" : ".provider-models-list")
        .scrollIntoViewIfNeeded();
      if (tab === "Catalog") {
        await expect(page.getByRole("textbox", { name: "Search models…" })).toBeVisible();
        await expect(page.getByText("GPT-6.1-Sol", { exact: true })).toBeVisible();
        const tailGap = await page.locator(".provider-models-list").evaluate((node) => {
          return (
            node.getBoundingClientRect().bottom -
            node.lastElementChild!.getBoundingClientRect().bottom
          );
        });
        expect(tailGap).toBeLessThanOrEqual(24);
      }
      await capture(surface);
      if (tab === "CLI" && width === 800) {
        await page.locator("[data-settings-scroller]").evaluate((node) => {
          node.scrollTop = node.scrollHeight;
        });
        await capture("cli-bottom");
        await page.locator("[data-settings-scroller]").evaluate((node) => {
          node.scrollTop = 0;
        });
      }
    }
  });

for (const { theme, width } of accountsMatrix) {
  test(`accounts and defaults provider states ${theme} ${width}`, async ({ page }) => {
    mkdirSync(accountsEvidence, { recursive: true });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const capture = async (state: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      await page.screenshot({ path: `${accountsEvidence}/${state}-${theme}-${width}.png` });
    };
    const openProviders = async (query = "") => {
      await page.goto(
        `/tests/browser/settings/settings.html?providersFixture&section=providers&theme=${theme}&lang=en${query}`,
      );
      await page.getByRole("tab", { name: "Providers", exact: true }).click();
      await expect(
        page.locator(".provider-cli-select:visible, .provider-cli-selector:visible").first(),
      ).toBeVisible();
    };
    const choose = async (provider: string) => {
      const picker = page.locator(".provider-cli-select").getByRole("button");
      if (await picker.isVisible()) {
        await picker.click();
        await page.getByRole("option", { name: new RegExp(`^${provider}\\b`) }).click();
        return;
      }
      const rail = page.locator(".provider-cli-selector");
      const item = rail.getByRole("button", { name: new RegExp(`^${provider}(?:,|$)`) });
      if (!(await item.isVisible())) await rail.getByText("Available to install").click();
      await item.click();
    };

    await openProviders();
    await choose("Claude Code");
    const accounts = page.locator('[data-setting-id="provider-accounts"]');
    await expect(accounts.getByText("Engineering workspace", { exact: true })).toBeVisible();
    await expect(
      accounts.getByRole("button", { name: "Sign in to Previous workspace" }),
    ).toBeVisible();
    await expect(accounts.locator('[data-setting-id="cli-path-claude"]')).toBeVisible();
    const compactPicker = page.locator(".provider-cli-select");
    if (await compactPicker.isVisible()) {
      await expect(compactPicker).toContainText("Claude Code");
    } else {
      await expect(page.locator(".provider-detail-head")).toBeHidden();
    }
    await capture("providers-overview");
    await accounts.getByRole("button", { name: "Actions for Engineering workspace" }).click();
    await expect(page.getByRole("menuitem", { name: "Edit account" })).toBeVisible();
    await capture("account-actions");
    await page.keyboard.press("Escape");

    await choose("Cursor");
    await expect(
      page.getByRole("button", { name: "Sign in to Cursor", exact: true }),
    ).toBeVisible();
    await expect(accounts.locator('[data-setting-id="cli-path-cursor"]')).toBeVisible();
    if (await compactPicker.isVisible()) await expect(compactPicker).toContainText("Cursor");
    await capture("provider-cli-sign-in");
    await choose("Grok Build");
    await expect(page.locator(".provider-detail-sign-in")).toBeVisible();
    await expect(accounts.locator('[data-setting-id="cli-path-grok"]')).toBeVisible();
    if (await compactPicker.isVisible()) await expect(compactPicker).toContainText("Grok Build");
    await choose("OpenCode");
    const ollama = page.getByRole("region", { name: "Local models (Ollama)", exact: true });
    await ollama.scrollIntoViewIfNeeded();
    await capture("provider-ollama");
    await choose("ACP Agent");
    await expect(page.locator(".provider-cli-detail")).toHaveAccessibleName("ACP Agent");
    await expect(page.getByRole("heading", { name: "ACP agents", exact: true })).toBeVisible();
    await capture("provider-custom-acp");

    await choose("Hermes Agent");
    const setup = page.getByRole("button", { name: "Show Hermes Agent CLI details" });
    await expect(setup).toHaveText("Set up");
    const rail = page.locator(".provider-cli-selector");
    if (await rail.isVisible()) {
      await rail.getByText("Available to install").click();
      await expect(rail.getByRole("button", { name: /^Hermes Agent,/ })).toHaveAttribute(
        "aria-current",
        "true",
      );
      await expect(rail.getByRole("button", { name: /^omp,/ })).toBeHidden();
    }
    await capture("provider-cli-missing");
    await setup.click();
    const cliDialog = page.getByRole("dialog", { name: "Hermes Agent CLI details" });
    await expect(cliDialog).toBeVisible();
    await capture("provider-cli-setup");
    await cliDialog.getByRole("button", { name: /^Edit Hermes Agent CLI path$/ }).click();
    await expect(cliDialog.getByRole("textbox", { name: "CLI path" })).toBeVisible();
    await capture("provider-cli-path");

    await openProviders();
    await choose("Pi");
    await page.evaluate(() => sessionStorage.setItem("fixture-check-pending", "1"));
    const check = page.getByRole("button", { name: "Check for updates: Pi", exact: true });
    const before = await check.boundingBox();
    await check.click();
    await expect(check).toHaveAttribute("aria-busy", "true");
    expect(await check.boundingBox()).toEqual(before);
    await capture("provider-cli-checking");

    await openProviders("&emptyProvider");
    await choose("Codex");
    await expect(
      accounts.getByText("No accounts. Add an account to sign in.", { exact: true }),
    ).toBeVisible();
    await capture("provider-accounts-empty");
  });
}

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`Models work limit usage feedback ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    mkdirSync("temp/verification/models-work-limits", { recursive: true });
    for (const state of ["normal", "reached", "unlimited"]) {
      const flags = state === "normal" ? "" : `&${state}`;
      await page.goto(
        `/tests/browser/settings/settings.html?modelLimits&theme=${theme}&lang=en${flags}`,
      );
      const workLimits = page.getByRole("region", { name: "Work limits", exact: true });
      await expect(workLimits.getByText("Used today", { exact: true })).toBeVisible();
      await expect(
        workLimits.getByText(
          state === "reached"
            ? "2h 5m of 2h 0m"
            : state === "unlimited"
              ? "1h 15m"
              : "1h 15m of 2h 0m",
          { exact: true },
        ),
      ).toBeVisible();
      // The reached state is an icon whose name is the label; the row adds no text of its own.
      const reached = workLimits.getByRole("img", { name: "Limit reached", exact: true });
      await expect(reached).toHaveCount(state === "reached" ? 1 : 0);
      if (state === "reached") expect((await reached.boundingBox())!.width).toBeLessThan(40);
      await expect(workLimits.getByRole("meter")).toHaveCount(state === "unlimited" ? 0 : 1);
      await page.getByRole("spinbutton", { name: "Daily agent minutes", exact: true }).fill("2880");
      await expect(
        workLimits.getByText(
          state === "reached"
            ? "2h 5m of 2h 0m"
            : state === "unlimited"
              ? "1h 15m"
              : "1h 15m of 2h 0m",
          { exact: true },
        ),
      ).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `temp/verification/models-work-limits/${state}-${theme}-${width}.png`,
      });
    }
  });

// Real template controls with memory-only settings persistence.
for (const { theme, width } of themeByWidth([1280, 800]))
  test(`template save feedback ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/settings/settings.html?section=chat&theme=${theme}&lang=en`);
    await page.getByRole("button", { name: "Add template", exact: true }).click();
    await page.getByRole("textbox", { name: "Template name", exact: true }).fill("Review code");
    const text = page.getByRole("textbox", { name: "Template text", exact: true });
    await text.fill("Find bugs and explain their impact.");
    await page.getByRole("button", { name: "Save templates", exact: true }).click();
    const saved = page.getByRole("button", { name: "Saved", exact: true });
    await expect(saved).toBeVisible();
    await expect(saved).toBeDisabled();
    await saved.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    mkdirSync("temp/verification/action-feedback", { recursive: true });
    await page.screenshot({
      path: `temp/verification/action-feedback/templates-saved-${theme}-${width}.png`,
    });
    await text.fill("Unsaved revision");
    await expect(page.getByRole("button", { name: "Save templates", exact: true })).toBeEnabled();
    await expect(saved).toHaveCount(0);
  });

for (const { theme, width } of themeByWidth([390, 768, 1024, 1440])) {
  test(`compact chat settings: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/settings/settings.html?section=chat&theme=${theme}&lang=en`);
    const chat = page.locator(".chat-settings");
    await expect(page.getByRole("button", { name: "Restore defaults", exact: true })).toHaveCount(
      0,
    );
    // With no templates the group shows only its empty row; Save appears once there is an edit.
    await expect(chat.getByText("No templates yet", { exact: true })).toBeVisible();
    await expect(chat.getByRole("button", { name: "Save templates", exact: true })).toHaveCount(0);
    const anchor = chat.getByRole("switch", { name: "Anchor prompts to top", exact: true });
    const wasChecked = await anchor.isChecked();
    await anchor.focus();
    await page.keyboard.press("Space");
    await expect(anchor).toBeChecked({ checked: !wasChecked });
    await page.reload();
    await expect(anchor).toBeChecked({ checked: !wasChecked });
    await expect(chat.locator("details, summary")).toHaveCount(0);
    await expect(
      chat.getByRole("switch", { name: "Continue when the limit resets", exact: true }),
    ).toBeVisible();
    const helperModels = chat.locator("#setting-helper-models");
    await expect(helperModels).toContainText("Helper models");
    const suggestions = chat.getByRole("switch", { name: "Message suggestions", exact: true });
    await expect(suggestions).toBeChecked();
    await suggestions.click();
    await expect(suggestions).not.toBeChecked();
    await suggestions.click();
    await expect(suggestions).toBeChecked();
    await expect(helperModels).not.toContainText("Model set in Settings");
    await expect(
      helperModels.getByRole("button", { name: "Manage models", exact: true }),
    ).toBeVisible();
    await expect(chat.locator("#setting-git-generation-default")).toHaveCount(0);
    // Chat width belongs to Appearance, not the Chat page.
    await expect(chat.locator("#setting-chat-width")).toHaveCount(0);
    const overflow = await chat.evaluate((root) =>
      [...root.querySelectorAll(".settings-row, .settings-group-heading, .settings-row-control")]
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.className),
    );
    expect(overflow).toEqual([]);
    mkdirSync("temp/verification/2026-10-18-chat-settings", { recursive: true });
    await page.locator("[data-settings-scroller]").evaluate((node) => {
      node.scrollTop = 0;
    });
    await page.screenshot({
      path: `temp/verification/2026-10-18-chat-settings/${theme}-${width}.png`,
    });
    await chat.getByRole("button", { name: "Add template", exact: true }).click();
    await expect(chat.getByRole("textbox", { name: "Template name", exact: true })).toBeVisible();
    await expect(chat.getByRole("button", { name: "Save templates", exact: true })).toBeEnabled();
  });
}

for (const [lang, startup, remote, profile, access] of [
  [
    "en",
    "Start MCP servers",
    "Remote MCP access",
    "Default browser profile",
    "Agent browser access",
  ],
  [
    "tr",
    "MCP sunucularını başlat",
    "Uzaktan MCP erişimi",
    "Varsayılan tarayıcı profili",
    "Ajanların tarayıcı erişimi",
  ],
]) {
  test(`settings search focuses exact MCP and browser controls in ${lang}`, async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 900 });
    for (const [query, fixture, selector] of [
      [startup, "mcp=1&mcpRemote", "#setting-mcp-loading button[aria-haspopup=listbox]"],
      [remote, "mcp=1&mcpRemote", "#setting-remote-mcp-access [role=switch]"],
      [
        profile,
        "browserProfiles",
        "#setting-browser-default-profile button[aria-haspopup=listbox]",
      ],
      [access, "browserProfiles", "#setting-browser-agent-access [role=switch]"],
    ]) {
      await page.goto(
        `/tests/browser/settings/settings.html?section=general&lang=${lang}&${fixture}`,
      );
      const search = page.locator(".settings-search");
      await search.getByRole("button").first().click();
      const input = search.getByRole("combobox");
      await input.fill(query);
      await expect(page.getByRole("option").first()).toContainText(query);
      await input.press("Enter");
      await expect(page.locator(selector)).toBeFocused();
    }
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`MCP computer and project credentials: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=mcp&mcp=1&mcpRemote&theme=${theme}`,
    );
    const path = `temp/verification/mcp-machine-management/${theme}-${width}`;
    const settings = page.locator("#setting-mcp-servers");
    const localAccess = page.locator("#setting-external-mcp-access").getByRole("heading", {
      name: /External MCP access\s*This computer/,
    });
    await expect(settings.getByRole("button", { name: "Open arc", exact: true })).toBeVisible();
    await settings.getByRole("button", { name: "Computer: This computer" }).click();
    await page.getByRole("option", { name: "Office PC", exact: true }).click();
    await expect(settings.getByRole("button", { name: "Open hostinger" })).toBeVisible();
    await expect(settings.getByRole("button", { name: "Open arc", exact: true })).toHaveCount(0);
    await expect(localAccess).toBeVisible();
    await page.screenshot({ path: `${path}-global.png` });

    await settings.getByRole("button", { name: "Add server", exact: true }).click();
    const add = page.getByRole("dialog", { name: "Add MCP server" });
    await expect(add.getByText("Save on Office PC", { exact: true })).toBeVisible();
    await expect(add.getByRole("textbox", { name: "Server URL" })).toBeVisible();
    await page.screenshot({ path: `${path}-add.png` });
    await add.getByRole("button", { name: "Cancel", exact: true }).click();

    await settings.getByRole("radio", { name: "Project", exact: true }).click();
    await expect(settings.getByText("Office PC", { exact: true })).toBeVisible();
    await expect(localAccess).toBeVisible();
    await page.screenshot({ path: `${path}-project.png` });
    await settings.getByRole("button", { name: "Open hostinger" }).click();
    const detail = page.getByRole("dialog", { name: "hostinger", exact: true });
    await expect(detail.getByText(/Office PC, storefront/)).toBeVisible();
    await expect(detail.getByText("Edit provider JSON")).toHaveCount(0);
    await expect(detail.getByRole("button", { name: "Show in folder" })).toHaveCount(0);
    await page.screenshot({ path: `${path}-detail.png` });

    await detail.getByRole("button", { name: "Set credentials", exact: true }).click();
    const credential = page.getByRole("dialog", { name: "Set project credentials" });
    await expect(credential.getByLabel("Header name")).toHaveValue("Authorization");
    await expect(credential.getByLabel("Secret value")).toHaveAttribute("type", "password");
    await page.screenshot({ path: `${path}-credentials.png` });
    await credential.getByLabel("Secret value").fill("Bearer synthetic-test-token");
    await credential.getByRole("button", { name: "Save credentials", exact: true }).click();
    await expect(credential).toHaveCount(0);
    await expect(detail.getByRole("button", { name: "Manage credentials" })).toBeVisible();
  });
}

for (const lang of ["en", "tr", "ja"]) {
  for (const [theme, width] of [
    ["light", 390],
    ["dark", 1440],
  ] as const) {
    test(`account, skill and archive subviews: ${lang} ${theme} ${width}`, async ({ page }) => {
      mkdirSync("temp/verification/settings-integrated/subviews", { recursive: true });
      const prefix = `temp/verification/settings-integrated/subviews/${lang}-${theme}-${width}`;
      await page.setViewportSize({ width, height: 900 });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const open = async (section: string) => {
        await page.goto(
          `/tests/browser/settings/settings.html?lang=${lang}&theme=${theme}&section=${section}`,
        );
        await expect(page.locator("main")).toHaveAttribute("data-fixture-labels", /account/);
        return JSON.parse(
          (await page.locator("main").getAttribute("data-fixture-labels"))!,
        ) as Record<string, string>;
      };
      const themeLabels = await open("appearance");
      await expect(page.locator("html")).toHaveClass(
        theme === "light" ? /theme-light/ : /^(?!.*theme-light)/,
      );
      // The scheme is a segmented radio group (System / Light / Dark), not three buttons.
      await expect(page.getByRole("radio", { name: themeLabels.theme, exact: true })).toBeChecked();
      // Dark-mode depth is a slider in the Tone group of the Theme tab, present only in dark.
      const brightness = page.locator('[data-setting-id="dark-lightness"]').getByRole("slider");
      if (theme === "light") await expect(brightness).toHaveCount(0);
      else await expect(brightness).toBeVisible();
      await page.screenshot({ path: `${prefix}-appearance-theme.png` });
      const scroller = page.locator("[data-settings-scroller]");
      const dimensions = await scroller.evaluate((node) => ({
        height: node.clientHeight,
        total: node.scrollHeight,
      }));
      for (
        let top = 0, frame = 0;
        top < dimensions.total;
        top += Math.max(1, dimensions.height - 80), frame++
      ) {
        await scroller.evaluate((node, top) => {
          node.scrollTop = top;
        }, top);
        await page.screenshot({
          path: `temp/verification/settings-integrated/screens/${lang}-${theme}-${width}-appearance-${frame}.png`,
        });
      }
      const labels = await open("providers");
      // Models is tabbed; accounts and CLI choices live under the Providers tab.
      await page.getByRole("tab", { name: labels.providersTab, exact: true }).click();
      const accounts = page.locator('[data-setting-id="provider-accounts"]');
      const add = accounts.getByRole("button", { name: labels.account, exact: true });
      for (const [index, provider] of ["Claude Code", "Codex"].entries()) {
        const providerSearch = page.locator(".provider-cli-select").getByRole("button");
        if (await providerSearch.isVisible()) {
          await providerSearch.click();
          await page.getByRole("option", { name: new RegExp(`^${provider}`) }).click();
        } else {
          const rail = page.locator(".provider-cli-selector");
          const item = rail.getByRole("button", { name: new RegExp(`^${provider},`) });
          if (!(await item.isVisible()))
            await rail.locator("details:not([open]) > summary").click();
          await item.click();
        }
        await add.click();
        const form = page.getByRole("dialog", { name: labels.account, exact: true });
        await expect(form).toBeVisible();
        const accountName = form.getByRole("textbox");
        await expect(accountName).toBeFocused();
        await accountName.fill("A very long review account name for layout checks");
        expect(await form.evaluate((node) => node.scrollWidth <= node.clientWidth + 2)).toBe(true);
        await page.screenshot({ path: `${prefix}-account-${index}.png` });
        await form.getByRole("button", { name: labels.cancel, exact: true }).click();
        await expect(form).toHaveCount(0);
      }
      const skillLabels = await open("skills");
      // Creation actions live in the toolbar's New menu.
      const addSkill = page.getByRole("button", { name: skillLabels.newMenu, exact: true });
      await addSkill.click();
      await page.getByRole("menuitem", { name: skillLabels.skill, exact: true }).click();
      const name = page.getByRole("textbox", { name: skillLabels.skillName, exact: true });
      await expect(name).toBeFocused();
      await name.fill("review-settings");
      await page.screenshot({ path: `${prefix}-skill-form.png` });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      // "New skill" opens a small dialog over the library; Cancel closes it and returns focus.
      await page
        .getByRole("dialog", { name: skillLabels.skill, exact: true })
        .getByRole("button", { name: skillLabels.cancel, exact: true })
        .click();
      await expect(name).toHaveCount(0);
      await expect(addSkill).toBeFocused();

      await page.addInitScript(() =>
        localStorage.setItem(
          "bycoda.archivedProjects",
          JSON.stringify([
            { path: "/fixture/long-archived-project-name-for-settings-review", archivedAt: 1 },
          ]),
        ),
      );
      const archiveLabels = await open("archive");
      const remove = page
        .locator('[data-setting-id="archived-projects"]')
        .getByRole("button", { name: archiveLabels.delete, exact: true });
      await remove.click();
      const confirmation = page.getByRole("dialog");
      await expect(confirmation).toBeVisible();
      await expect(
        confirmation.getByRole("button", { name: archiveLabels.cancel, exact: true }),
      ).toBeFocused();
      await expect(page.locator("main")).toHaveAttribute("data-fixture-deletions", "0");
      expect(await confirmation.evaluate((node) => node.scrollWidth <= node.clientWidth + 2)).toBe(
        true,
      );
      await page.screenshot({ path: `${prefix}-archive-confirmation.png` });
      await page.keyboard.press("Escape");
      await expect(confirmation).toHaveCount(0);
      await expect(page.locator("main")).toHaveAttribute("data-fixture-deletions", "0");
      expect(
        await page.evaluate(
          () => JSON.parse(localStorage.getItem("bycoda.archivedProjects")!).length,
        ),
      ).toBe(1);
      expect(errors).toEqual([]);
    });
  }
}

test("an empty import tab distinguishes configured servers from new discoveries", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto("/tests/browser/settings/settings.html?section=mcp&mcp=1&lang=en");
  const servers = page.locator("#setting-mcp-servers");
  await expect(servers.getByRole("button", { name: "Open arc", exact: true })).toBeVisible();
  await servers.getByRole("tab", { name: /^Found in your agents/ }).click();
  await expect(servers.getByText("No additional servers found in your agents")).toBeVisible();
});

for (const { theme, width } of themeByWidth([390, 768, 1024, 1440])) {
  test(`compact MCP connections: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/settings/settings.html?section=mcp&mcp=1&theme=${theme}`);
    const connections = page.locator("#setting-mcp-servers");
    const list = connections.getByRole("tabpanel", { name: /^MCP servers/ });
    // One row per connection; each row opens its detail sheet through exactly one button.
    const details = list.locator("[data-collection-key]:has(button[aria-label^='Open '])");
    // The continuous list renders every loaded connection below its window threshold,
    // without a "Show more connections" continuation or a range status.
    await expect(details).toHaveCount(25);
    await expect(
      connections.getByRole("button", { name: "Show more connections", exact: true }),
    ).toHaveCount(0);
    for (const row of await details.all())
      await expect(row.locator("button[aria-label^='Open ']")).toHaveCount(1);
    await page.screenshot({
      path: `temp/verification/2026-10-16-ui-system/W5a-SETTINGS-mcp-${theme}-${width}.png`,
    });
    const scroller = page.locator("[data-settings-scroller]");
    await connections.getByRole("searchbox", { name: "Search MCP servers" }).fill("server-24");
    await expect(details).toHaveCount(1);
    // Rows do not expand inline: the config path stays searchable and the row opens a detail
    // sheet with its configuration (Show in folder / Copy config path).
    await connections.getByRole("searchbox", { name: "Search MCP servers" }).fill("config-24.json");
    await expect(details).toHaveCount(1);
    await expect(details).toContainText("server-24");
    await details.getByRole("button", { name: "Open server-24", exact: true }).click();
    const detail = page.getByRole("dialog", { name: "server-24", exact: true });
    await expect(detail.getByRole("button", { name: "Show in folder", exact: true })).toBeEnabled();
    await expect(
      detail.getByRole("button", { name: "Copy config path", exact: true }),
    ).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);
    expect(await scroller.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await connections.getByRole("searchbox").fill("missing-server");
    await expect(connections.getByText("No MCP servers match your search.")).toBeVisible();
    await connections.getByRole("searchbox").fill("Codex");
    await expect(details).toHaveCount(12);
    await connections.getByRole("searchbox").fill("");
    await expect(details).toHaveCount(25);
    // The connection list adds no range or loading status. Built-in tool history starts
    // collapsed; opened, it holds the only status: this fixture has no Hub session state.
    await expect(connections.getByRole("status")).toHaveCount(0);
    await connections.locator("summary").filter({ hasText: "Built-in tool history" }).click();
    await expect(connections.getByRole("status")).toHaveText([
      "Session attachment status is unavailable.",
    ]);
    mkdirSync("temp/verification/2026-10-15-mcp", { recursive: true });
    await page.screenshot({ path: `temp/verification/2026-10-15-mcp/${theme}-${width}.png` });
  });
}

for (const { theme, width } of accountsMatrix)
  test(`bounded helper models and single account ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const open = async (fixture: string) => {
      await page.goto(
        `/tests/browser/settings/settings.html?providersFixture&${fixture}&section=providers&theme=${theme}&lang=en`,
      );
      await page.getByRole("tab", { name: "Defaults", exact: true }).click();
    };
    await open("namedLikeProvider");
    const card = page.locator("#setting-default-provider");
    await expect(card.getByRole("button", { name: /^Default provider/ })).toContainText("Codex");
    await expect(card.getByText("Codex", { exact: true })).toHaveCount(1);
    await open("helperAccounts&manyHelpers");
    await page.getByRole("button", { name: /^Provider defaults/ }).click();
    await page.getByRole("option").filter({ hasText: "Antigravity" }).click();
    await page.getByRole("button", { name: "Use Shop for Sonnet 5.5, Haiku 5.5" }).click();
    const list = page.locator("ul:has(> [data-delegation-model])");
    await expect(list).toBeVisible();
    expect(await list.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    await list.evaluate((node) => node.scrollIntoView({ block: "center" }));
    await page.screenshot({
      path: `temp/verification/provider-layout/helpers-${theme}-${width}.png`,
    });
    await list.getByRole("listitem").last().scrollIntoViewIfNeeded();
    await expect(list.getByRole("listitem").last()).toBeInViewport();
  });

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`default choice and helper accounts ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/settings/settings.html?providersFixture&helperAccounts&section=providers&theme=${theme}&lang=en`,
    );
    await page.getByRole("tab", { name: "Defaults", exact: true }).click();
    const card = page.locator('[data-setting-id="default-provider"]');
    await expect(card.getByRole("button", { name: /^Default provider/ })).toContainText(
      "Claude Code",
    );
    await expect(card.getByRole("button", { name: /^Default account/ })).toContainText("Studio");
    await expect(card.getByRole("button", { name: /^Default model/ })).toContainText("Opus 5.5");
    await page.getByRole("button", { name: /^Provider defaults/ }).click();
    const providers = page.getByRole("option");
    await expect(providers.first()).toHaveText("Claude Code");
    // Turned off in the fixture.
    await expect(providers.filter({ hasText: /OpenCode|^Pi$/ })).toHaveCount(0);
    await providers.filter({ hasText: "Antigravity" }).click();
    const unclear = page.locator("[data-helper-account-fix]");
    await expect(unclear).toHaveCount(2);
    await expect(unclear.getByText("Unavailable")).toHaveCount(0);
    await page.getByRole("button", { name: "Use Shop for Sonnet 5.5, Haiku 5.5" }).click();
    await expect(unclear).toHaveCount(1);
    await expect(page.locator("[data-delegation-model]")).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
