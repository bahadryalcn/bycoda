import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { THEMES, themeByWidth } from "../support/uiLayoutAssertions";

/** The groups and computers sit beside the list, or behind its back button on a narrow page. */
async function browseSkills(page: Page) {
  const nav = page.getByRole("navigation", { name: "Skill library" });
  const back = page.getByRole("button", { name: "Show groups and computers", exact: true });
  await expect(nav.or(back)).toBeVisible();
  if (await back.isVisible()) await back.click();
  await expect(nav).toBeVisible();
  return nav;
}

async function filterSkills(page: Page, name: string) {
  const radio = page
    .getByRole("radiogroup", { name: "Show skills", exact: true })
    .getByRole("radio", { name: new RegExp(`^${name}(?:, [0-9]+)?$`) });
  const trigger = page.getByRole("button", { name: /^Show skills: / });
  await expect(radio.or(trigger)).toBeVisible();
  if (await radio.isVisible()) return radio.click();
  await trigger.click();
  await page.getByRole("option", { name: new RegExp(`^${name}(?: [(][0-9]+[)])?$`) }).click();
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`skill group checklist ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=skills&skills=1&skillGroupSources=1&theme=${theme}&lang=en`,
    );
    const nav = await browseSkills(page);
    await nav.getByRole("button", { name: "New group", exact: true }).click();
    await page.getByRole("textbox", { name: "Group name" }).fill("Skills and agent setup");
    await page.getByRole("button", { name: "Save", exact: true }).click();

    const editor = page.getByRole("dialog", { name: "Choose skills for Skills and agent setup" });
    await expect(editor.getByRole("checkbox")).toHaveCount(6);
    const dir = "temp/verification/2026-12-03-ui-batch/W-E10";
    mkdirSync(dir, { recursive: true });
    await editor.screenshot({ path: `${dir}/after-${theme}-${width}.png` });

    const codexSkill = editor.getByRole("checkbox", {
      name: "skill-creator, Codex",
      exact: true,
    });
    const claudeSkill = editor.getByRole("checkbox", {
      name: "skill-creator, Claude Code",
      exact: true,
    });
    // Same name and source in two scopes: the scope tells them apart.
    await expect(
      editor.getByRole("checkbox", {
        name: "find-skills, .agents/skills, All projects",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      editor.getByRole("checkbox", {
        name: "find-skills, .agents/skills, Project",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      editor.getByRole("checkbox", { name: "find-skills, Claude Code", exact: true }),
    ).toBeVisible();
    await expect(codexSkill).toHaveAccessibleDescription(/Create or refine a Codex skill/);
    const codexRow = editor.getByRole("listitem").filter({
      has: page.getByRole("checkbox", { name: "skill-creator, Codex", exact: true }),
    });
    const sourceIcon = codexRow.locator("img");
    await expect(sourceIcon).toBeVisible();
    await sourceIcon.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Codex");
    await codexRow.getByText(/^Create or refine a Codex skill/).hover();
    await expect(page.getByRole("tooltip")).toContainText("across different workspaces.");

    await codexSkill.focus();
    await page.keyboard.press("Space");
    await expect(codexSkill).toBeChecked();
    await expect(claudeSkill).toBeChecked();
    await editor.getByRole("radio", { name: "In group", exact: true }).click();
    await expect(editor.getByRole("listitem")).toHaveCount(2);
    await editor.getByRole("searchbox").fill("Codex");
    await expect(editor.getByRole("listitem")).toHaveCount(1);
    await editor.getByRole("checkbox", { name: "Select all 1 shown" }).click();
    await expect(codexSkill).not.toBeChecked();
    await codexSkill.click();
    await editor.getByRole("button", { name: "Done", exact: true }).click();
    // The group's own list shows its members with the command that runs them.
    await expect(editor).toHaveCount(0);
    await expect(
      page.getByText("Type /group-skills-and-agent-setup in a message to use this group."),
    ).toBeVisible();
    await expect(page.locator("[data-skill-list]").getByRole("switch")).toHaveCount(2);
    await page.screenshot({ path: `${dir}/group-${theme}-${width}.png` });
  });
}

for (const { theme, width } of themeByWidth([390, 800, 1280])) {
  test(`skill grouping with AI ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=skills&skills=1&skillGrouping=1&theme=${theme}&lang=en`,
    );
    const nav = await browseSkills(page);
    const grouping = nav.getByRole("button", { name: "Group with AI", exact: true });
    await grouping.click();
    const dialog = page.getByRole("dialog", { name: "Group with AI", exact: true });
    const suggested = dialog.getByRole("list", { name: "Suggested groups", exact: true });
    await expect(suggested.getByRole("listitem")).toHaveCount(4);
    await expect(dialog.getByText("Adds to your group", { exact: true })).toBeVisible();
    // Rename one group, drop another and take one skill out.
    await suggested.getByRole("textbox", { name: "Group name" }).first().fill("React work");
    await dialog.getByRole("checkbox", { name: "Include Feature demos", exact: true }).click();
    await dialog.getByRole("button", { name: "Leave out ffmpeg", exact: true }).click();
    await expect(dialog.getByText(/^Stay ungrouped: .*ffmpeg/)).toBeVisible();
    const sizes = await dialog.evaluate((element) =>
      [...element.querySelectorAll("*"), element].every(
        (node) =>
          getComputedStyle(node).overflowX === "hidden" ||
          !["auto", "scroll"].includes(getComputedStyle(node).overflowX) ||
          node.scrollWidth <= node.clientWidth,
      ),
    );
    expect(sizes, "nothing in the dialog scrolls sideways").toBe(true);
    mkdirSync("temp/verification/skill-grouping-2026-12-31", { recursive: true });
    await page.screenshot({
      path: `temp/verification/skill-grouping-2026-12-31/review-${theme}-${width}.png`,
    });
    await dialog.getByRole("button", { name: "Save groups", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(nav.getByRole("button", { name: /^Interface design/ })).toContainText("4");
    await expect(nav.getByRole("button", { name: /^React work/ })).toContainText("3");
    await expect(nav.getByRole("button", { name: /^Product videos/ })).toContainText("3");
    await expect(nav.getByRole("button", { name: /^Feature demos/ })).toHaveCount(0);
    await page.screenshot({
      path: `temp/verification/skill-grouping-2026-12-31/saved-${theme}-${width}.png`,
    });
    // This SettingsView fixture has no workspace navigation owner. Verify its
    // public navigation request without pretending to exercise the app shell.
    await page.evaluate(() => {
      window.addEventListener(
        "bycoda:open-models-settings",
        (event) => {
          document.documentElement.dataset.requestedModelsTab = (
            event as CustomEvent<string>
          ).detail;
        },
        { once: true },
      );
    });
    await grouping.click();
    await dialog.getByRole("button", { name: "Manage models", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-requested-models-tab", "roles");
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`skill folder search reveal ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=general&skills=1&theme=${theme}&lang=en`,
    );
    const reveal = async () => {
      await page.getByRole("button", { name: "Search settings", exact: true }).click();
      await page
        .getByRole("combobox", { name: "Search settings", exact: true })
        .fill("Skill folders");
      await page.getByRole("option").first().click();
    };
    await reveal();
    const folders = page.locator('[role="dialog"] [data-setting-id="skill-folders"]');
    await expect(folders).toBeVisible();
    await page.screenshot({
      path: `temp/verification/component-families/skill-search-${theme}-${width}.png`,
    });
    await page.keyboard.press("Escape");
    await expect(folders).toHaveCount(0);
    await reveal();
    await expect(folders).toBeVisible();
  });
}

for (const { theme, width } of themeByWidth([390, 768, 1024, 1440])) {
  test(`skills workspace ${theme} ${width}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/settings/settings.html?section=skills&skills=1&theme=${theme}`);
    await page.getByRole("button", { name: "arc", exact: true }).click();
    // The preview opens read-only; the Edit mode exposes the instructions editor.
    await page.getByRole("radio", { name: "Edit", exact: true }).click();
    const editor = page.getByRole("textbox", { name: "Skill instructions", exact: true });
    await expect(editor).toBeVisible();
    await editor.fill("---\nname: arc\n---\n\n# Edited instructions\n");
    // A draft shows as an enabled Save beside Discard changes.
    await expect(page.getByRole("button", { name: "Discard changes", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const panel = page.getByRole("complementary", { name: "Skill preview" });
    const bounds = await panel.boundingBox();
    expect(bounds!.height).toBeGreaterThan(600);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(901);
    if (width === 1440) {
      // The preview takes the list's place; groups and computers stay beside it.
      const nav = page.getByRole("navigation", { name: "Skill library" });
      await expect(nav).toBeVisible();
      expect(bounds!.width).toBeGreaterThan((await nav.boundingBox())!.width * 2);
    }
    mkdirSync("temp/verification/skills-workspace", { recursive: true });
    await page.screenshot({ path: `temp/verification/skills-workspace/${theme}-${width}.png` });
    await page.getByRole("button", { name: /^(Close skill preview|Back)$/ }).click();
    await expect(page.getByRole("textbox", { name: "Filter skills", exact: true })).toBeVisible();
    if (width === 1440) {
      const actions = page.getByRole("button", { name: "Actions for arc", exact: true });
      await actions.click();
      const menu = page.getByRole("menu", { name: "Actions for arc", exact: true });
      await expect(menu).toBeVisible();
      await expect(menu).toBeFocused();
      // On/off and groups sit on the row; the menu holds only the file actions.
      const firstItem = menu.getByRole("menuitem", { name: "Copy path", exact: true });
      await expect(menu).toHaveAttribute(
        "aria-activedescendant",
        (await firstItem.getAttribute("id"))!,
      );
      await page.keyboard.press("End");
      await expect(menu).toHaveAttribute(
        "aria-activedescendant",
        (await menu.getByRole("menuitem", { name: "Delete", exact: true }).getAttribute("id"))!,
      );
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(actions).toBeFocused();
    }
    expect(errors).toEqual([]);
  });
}

// Production skill editor, memory-only filesystem/Host fixture ports.
for (const { theme, width } of themeByWidth([1280, 800]))
  test(`skill save feedback ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/settings/settings.html?section=skills&skills=1&theme=${theme}`);
    await page.getByRole("button", { name: "arc", exact: true }).click();
    await page.getByRole("radio", { name: "Edit", exact: true }).click();
    const editor = page.getByRole("textbox", { name: "Skill instructions", exact: true });
    await expect(editor).toBeVisible();
    await editor.fill("---\nname: arc\n---\n\n# Updated instructions\n");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const saved = page.getByRole("button", { name: "Saved", exact: true });
    await expect(saved).toBeVisible();
    await expect(saved).toBeDisabled();
    await expect(page.getByText("Skill saved.", { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    mkdirSync("temp/verification/action-feedback", { recursive: true });
    await page.screenshot({
      path: `temp/verification/action-feedback/skills-saved-${theme}-${width}.png`,
    });
    await editor.fill("---\nname: arc\n---\n\n# Further edit\n");
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    await expect(saved).toHaveCount(0);
  });

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`skills library across machines ${theme} ${width}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 860 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=skills&skills=1&machines=1&theme=${theme}`,
    );
    const dir = "temp/verification/skills-redesign";
    mkdirSync(dir, { recursive: true });
    await expect(page.getByRole("button", { name: "remote-notes", exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: "On tailm", exact: true }).first()).toBeVisible();
    await expect(page.getByText("Permission", { exact: true })).toHaveCount(0);
    await page.screenshot({ path: `${dir}/list-${theme}-${width}.png` });

    await expect(
      page.getByRole("button", { name: "Copy skill-2 to tailm", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy arc to tailm", exact: true })).toHaveCount(
      0,
    );
    await page.getByRole("button", { name: "skill-2, Off", exact: true }).click();
    await page.getByRole("tab", { name: "Computers", exact: true }).click();
    const computers = page.getByRole("list", { name: "Computers", exact: true });
    await expect(computers).toContainText("Not installed");
    await page.screenshot({ path: `${dir}/machines-${theme}-${width}.png` });
    await page.getByRole("button", { name: /^(Close skill preview|Back)$/ }).click();

    await page.getByRole("button", { name: "New", exact: true }).click();
    await page.getByRole("menuitem", { name: "Discover skills", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.screenshot({ path: `${dir}/discover-${theme}-${width}.png` });
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "New", exact: true }).click();
    await page.getByRole("menuitem", { name: "New skill", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Skill name" })).toHaveValue("");
    await page.screenshot({ path: `${dir}/new-skill-${theme}-${width}.png` });
    await page.keyboard.press("Escape");
    expect(errors).toEqual([]);
  });
}
for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`shared collection presentation ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const dir = "temp/verification/component-inventory-skills";
    mkdirSync(dir, { recursive: true });
    for (const section of ["terminal", "notifications"]) {
      await page.goto(
        `/tests/browser/settings/settings.html?section=${section}&${section}=1&theme=${theme}`,
      );
      const collection = page.locator(".settings-collection").first();
      // The terminal host list sits flat inside its settings Group; the project
      // notification collection is its own card.
      if (section === "terminal")
        await expect(collection).not.toHaveAttribute("data-surface-variant");
      else await expect(collection).toHaveAttribute("data-surface-variant", "card");
      const row = collection.locator("[data-action-host]").first();
      await expect(row).toBeVisible();
      await row.scrollIntoViewIfNeeded();
      await row.hover();
      expect(await row.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain(
        "linear-gradient",
      );
      const button = row.getByRole("button").first();
      await button.focus();
      await expect(button).toBeFocused();
      await page.screenshot({ path: `${dir}/${section}-${theme}-${width}.png` });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
    await page.goto(
      `/tests/browser/settings/settings.html?section=skills&skills=1&machines=1&theme=${theme}`,
    );
    const skill = page.getByRole("button", { name: "remote-notes", exact: true });
    const row = skill.locator("xpath=ancestor::*[@data-action-host][1]");
    await expect(row).toHaveCount(1);
    await skill.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(skill).toBeFocused();
    // Keyboard focus is shown as the row highlight (same cue as hover), not an outline.
    expect(await row.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain(
      "linear-gradient",
    );
    const action = row.getByRole("button", { name: "Actions for remote-notes", exact: true });
    await expect(action).toHaveCSS("opacity", "1");
    await row.hover();
    await page.screenshot({ path: `${dir}/skill-row-${theme}-${width}.png` });
    await skill.click();
    // The preview replaces the visible list; its retained row remains selected.
    await expect(
      page.locator('[data-action-host][data-selected="true"]').filter({
        has: page.locator('button[aria-label="remote-notes"]'),
      }),
    ).toHaveCount(1);
  });
}

// One-click library: row switch, row group picker and visible filter chips.
for (const theme of THEMES)
  for (const width of [1280, 800])
    test(`skills one-click library ${theme} ${width}`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/settings/settings.html?section=skills&skills=1&theme=${theme}&lang=en`,
      );
      const dir = "temp/verification/wave4/mcp-skills";
      mkdirSync(dir, { recursive: true });
      const list = page.getByRole("region", { name: "Skills", exact: true });
      const search = list.getByRole("textbox", { name: "Filter skills" });
      const create = list.getByRole("button", { name: "New", exact: true });
      await expect(create).toBeVisible();
      expect(
        await create.evaluate((node) =>
          [node, ...node.querySelectorAll("span")].every(
            (part) => part.scrollWidth <= part.clientWidth + 1,
          ),
        ),
      ).toBe(true);
      expect(await search.evaluate((node) => node.clientWidth)).toBeGreaterThanOrEqual(144);
      await expect(list.getByRole("switch", { name: "Enable arc", exact: true })).toBeChecked();
      await expect(
        list.getByRole("switch", { name: "Enable skill-2", exact: true }),
      ).not.toBeChecked();
      // Status chips narrow the list without the search box.
      await filterSkills(page, "Off");
      await expect(list.getByRole("switch")).toHaveCount(1);
      await filterSkills(page, "All");

      if (width < 1000) return expect(errors).toEqual([]); // The narrow row leaves the group out.

      // A group is one click from the row: the add icon opens the group checklist.
      const row = list.locator("[data-action-host]").filter({
        has: page.getByRole("button", { name: "arc", exact: true }),
      });
      await row.hover();
      await row.getByRole("button", { name: "Add to group", exact: true }).click();
      await page.getByRole("menuitem", { name: "New group…", exact: true }).click();
      await page.getByRole("textbox", { name: "Group name" }).fill("Design and interface review");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(
        row.getByRole("button", { name: "Group: Design and interface review", exact: true }),
      ).toBeVisible();
      // The list stays in view; the navigation now offers the new group.
      const nav = page.getByRole("navigation", { name: "Skill library" });
      await nav.getByRole("button", { name: /^Design and interface review/ }).click();
      await expect(list.getByRole("switch")).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({ path: `${dir}/skills-grouped-${theme}-${width}.png` });
      await nav.getByRole("button", { name: /^All skills/ }).click();
      await row
        .getByRole("button", { name: "Group: Design and interface review", exact: true })
        .click();
      await expect(
        page.getByRole("menuitemcheckbox", { name: "Design and interface review" }),
      ).toBeChecked();
      await page.screenshot({ path: `${dir}/skills-group-picker-${theme}-${width}.png` });
      await page.keyboard.press("Escape");
      expect(errors).toEqual([]);
    });
