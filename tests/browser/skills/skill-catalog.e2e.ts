import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { HARNESSES, HARNESS_TITLE } from "../../../src/shared/model/harnessIdentity";
import { themeByWidth } from "../support/uiLayoutAssertions";

const folder = "temp/verification/2026-11-04-skill-marketplace";

// Discovery lives in the "New" menu of the list header, next to New skill.
async function discover(page: Page, label = "Discover skills", menu = "New") {
  await page.getByRole("button", { name: menu, exact: true }).click();
  await page.getByRole("menuitem", { name: label, exact: true }).click();
}
test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`skill reach ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/skills/skill-catalog.html?theme=${theme}&startCost&reach=missing`,
    );
    const row = page.getByRole("button", { name: /^project-guide, On, but it did not arrive/ });
    await expect(row).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^bykit, On here, but its feature is off/ }),
    ).toBeVisible();
    await row.click();
    const reach = page.getByLabel("How agents get this skill");
    await expect(reach).toContainText("Did not arrive");
    await expect(reach).toContainText("Claude Code");
    await expect(reach).toContainText("Found by name through Bycoda");
    expect(await reach.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `temp/verification/skill-delivery/reach-${theme}-${width}.png`,
    });
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`skill start cost ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/skills/skill-catalog.html?theme=${theme}&startCost`);
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Start cost", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Skill start cost" });
    await expect(
      dialog.getByText("Partial estimate. Some skill metadata was omitted."),
    ).toBeVisible();
    await expect(dialog.getByText("1,296", { exact: true })).toBeVisible();
    await expect(dialog.getByText("324", { exact: true })).toBeVisible();
    const table = dialog.getByRole("table", { name: "Skill descriptions by size" });
    await expect(table.getByRole("row").nth(1)).toContainText("testing-workflow");
    await expect(table.getByRole("row").nth(2)).toContainText("release-checklist");
    await expect(table.getByRole("row").nth(3)).toContainText("project-guide");
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `temp/verification/skills-start-cost/start-cost-${theme}-${width}.png`,
    });

    await dialog.getByRole("button", { name: /^Provider:/ }).click();
    await page.getByRole("option", { name: HARNESS_TITLE[HARNESSES[2]], exact: true }).click();
    await expect(
      dialog.getByText("This adapter cannot verify which skills the provider loads at startup."),
    ).toBeVisible();
    await expect(
      dialog.getByText("Partial estimate. Some skill metadata was omitted."),
    ).toHaveCount(0);
    await dialog.getByRole("button", { name: /^Provider:/ }).click();
    await page.getByRole("option", { name: HARNESS_TITLE[HARNESSES[5]], exact: true }).click();
    await expect(
      dialog.getByText("bycoda passes explicit skill paths when restrictions apply."),
    ).toBeVisible();
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`catalog ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/skills/skill-catalog.html?theme=${theme}`);
    mkdirSync(folder, { recursive: true });
    await expect(page.getByRole("button", { name: "New", exact: true })).toBeVisible();
    await page.screenshot({ path: `${folder}/library-${theme}-${width}.png` });
    await discover(page);
    const catalog = page.getByRole("dialog", { name: "Recommended skills" });
    await expect(catalog).toBeVisible();
    await expect(catalog.getByRole("heading", { name: "impeccable", exact: true })).toBeVisible();
    // "Before you install" is now a disclosure above the list, so scope to the skill's own recipe.
    const firstRecipe = catalog
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: "impeccable", exact: true }) })
      .locator("details");
    await firstRecipe.locator("summary").click();
    await expect(firstRecipe.locator("code")).toContainText("skills@1.7.6");
    await expect(firstRecipe.locator("code")).toContainText(
      "https://github.com/pbakaus/impeccable/tree/main/.agents/skills/impeccable",
    );
    // The installer reference lives in the catalog's info popover, not in each recipe.
    await catalog.getByRole("button", { name: "Help", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Installer reference", exact: true }),
    ).toBeVisible();
    await catalog.getByRole("button", { name: "Help", exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: `${folder}/catalog-${theme}-${width}.png` });
    await catalog.getByRole("button", { name: "Install impeccable", exact: true }).click();
    await expect(
      catalog.getByRole("button", { name: "Install impeccable", exact: true }),
    ).toBeDisabled();
    await expect(catalog.getByText("Installed", { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: `${folder}/installed-${theme}-${width}.png` });
  });
}
test("unknown completion checks status without resending", async ({ page }) => {
  await page.goto("/tests/browser/skills/skill-catalog.html?result=unknown");
  await discover(page);
  await page.getByRole("button", { name: "Install impeccable", exact: true }).click();
  await page.screenshot({ path: `${folder}/unknown-dark-1280.png` });
  await page.getByRole("button", { name: "Check installation of impeccable" }).click();
  await expect(
    page.getByRole("button", { name: "Install impeccable", exact: true }),
  ).toBeDisabled();
  expect(
    await page.evaluate(
      () =>
        (
          window as unknown as { skillCatalogFixtureCalls: { command: string }[] }
        ).skillCatalogFixtureCalls.filter((call) => call.command === "skill_catalog_install")
          .length,
    ),
  ).toBe(1);
});

test("selected scope and provider reach installation boundary", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/tests/browser/skills/skill-catalog.html");
  await discover(page);
  await page.getByRole("button", { name: "Install to…", exact: true }).click();
  await page.getByRole("button", { name: /^Installation scope:/ }).click();
  await page.getByRole("option", { name: "This project", exact: true }).click();
  await page.getByRole("button", { name: /^Provider:/ }).click();
  await page.getByRole("option", { name: "Codex", exact: true }).click();
  await page.screenshot({ path: `${folder}/target-dark-1280.png` });
  // Close the target popover; the choice is summarized beside the button.
  await page.getByRole("button", { name: "Install to…", exact: true }).click();
  await expect(page.getByText("This project", { exact: false }).first()).toBeVisible();
  await page.getByRole("button", { name: "Install impeccable", exact: true }).click();
  const calls = await page.evaluate(
    () => (window as unknown as { skillCatalogFixtureCalls: unknown[] }).skillCatalogFixtureCalls,
  );
  expect(calls).toContainEqual(
    expect.objectContaining({
      command: "skill_catalog_install",
      args: expect.objectContaining({ scope: "project", provider: "codex", cwd: "/fixture" }),
    }),
  );
});

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`download failure ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/skills/skill-catalog.html?result=failed&theme=${theme}`);
    await discover(page);
    await page.getByRole("button", { name: "Install impeccable", exact: true }).click();
    await expect(page.getByText("Could not install the skill.", { exact: true })).toBeVisible();
    // The raw download error sits behind the failure's Details control.
    await page.getByRole("button", { name: /^Details/ }).click();
    await expect(
      page.getByText("Could not download skill source (HTTP 503).", { exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: `${folder}/failed-${theme}-${width}.png` });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Install impeccable", exact: true }),
    ).toBeEnabled();
  });
}

test("Turkish catalog searches translated purposes", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto("/tests/browser/skills/skill-catalog.html?lang=tr&theme=light");
  await discover(page, "Yetenek keşfet", "Yeni");
  await page.getByRole("searchbox", { name: "Önerilen skill’lerde ara" }).fill("tasarım");
  await expect(page.getByRole("heading", { name: "impeccable", exact: true })).toBeVisible();
  await page.screenshot({ path: `${folder}/turkish-light-800.png` });
});

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`skill split shared frames ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/skills/skill-catalog.html?theme=${theme}`);
    await page
      .getByRole("button", { name: /project-guide/ })
      .first()
      .click();
    await page.getByRole("radio", { name: "Split", exact: true }).click();
    const source = page.getByRole("region", { name: "Skill instructions", exact: true });
    await expect(source).toBeVisible();
    const editor = source.locator(".cm-content");
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("\nRetain shared-frame draft.");
    await expect(editor).toContainText("Retain shared-frame draft.");
    await expect(source).toHaveCSS(
      width === 800 ? "border-block-end-width" : "border-inline-end-width",
      "1px",
    );
    mkdirSync("temp/verification/search-skills-notes", { recursive: true });
    await page.screenshot({
      path: `temp/verification/search-skills-notes/skills-${theme}-${width}.png`,
    });
    await page.getByRole("radio", { name: "Preview", exact: true }).click();
    await page.getByRole("radio", { name: "Split", exact: true }).click();
    await expect(editor).toContainText("Retain shared-frame draft.");
    await page.setViewportSize({ width: 600, height: 900 });
    await page.getByRole("button", { name: "Back", exact: true }).click();
    const library = page.getByRole("region", { name: "Skills", exact: true });
    await expect(library).toBeVisible();
    await expect(library).toHaveCSS("border-inline-end-width", "0px");
    await expect(library).toHaveCSS("border-block-end-width", "0px");
    await page
      .getByRole("button", { name: /project-guide/ })
      .first()
      .click();
    // Skill preview reopens read-only; switch to Split to reach the retained draft.
    await page.getByRole("radio", { name: "Split", exact: true }).click();
    await expect(page.locator(".cm-content")).toContainText("Retain shared-frame draft.");
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`skill machine hairlines ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/skills/skill-catalog.html?theme=${theme}&machinePanel`);
    const list = page.getByRole("list", { name: "Computers", exact: true }),
      rows = list.getByRole("listitem");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toHaveCSS("border-block-end-width", "1px");
    await expect(rows.last()).toHaveCSS("border-block-end-width", "0px");
    await expect(rows.first().getByRole("switch")).toBeChecked();
    await rows.first().getByRole("switch").click();
    await expect(rows.first().getByRole("switch")).not.toBeChecked();
    // An installed copy with a known preference is shown by its switch alone, with no status text.
    await expect(rows.first()).not.toContainText("Not installed");
    await expect(rows.last()).toContainText("Not installed");
    await page.screenshot({
      path: `temp/verification/search-skills-notes/skill-machines-${theme}-${width}.png`,
    });
  });
}
