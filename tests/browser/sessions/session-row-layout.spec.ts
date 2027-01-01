import { expect, test } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  PANE_MATRIX,
  expectLayoutContracts,
  openPane,
  themeByWidth,
} from "../support/uiLayoutAssertions";

const evidence = path.resolve("temp/verification/2026-11-04-last-sessions-workspace");
const titleEvidence = path.resolve("temp/verification/2026-11-04-session-titles");

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`unified session toolbar ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?session-toolbar&virtual-folders&wide-workspace&${theme}`,
    );
    const directory = path.resolve("temp/verification/wave6/sidebar-session-toolbar");
    await mkdir(directory, { recursive: true });
    const header = page.locator("[data-workspace-header]");
    const view = header.getByRole("button", { name: "View", exact: true });
    const capture = (surface: typeof header, state: string) =>
      surface.screenshot({ path: path.join(directory, `${theme}-${width}-${state}.png`) });
    await expect(
      header.getByRole("button", { name: "Search sessions", exact: true }),
    ).toBeVisible();
    await expect(view).toBeVisible();
    await capture(header, "idle");

    await view.click();
    const panel = page.getByRole("dialog", { name: "View", exact: true });
    await expect(panel.getByRole("button", { name: "Organize sessions with AI" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Import history" })).toBeVisible();
    const box = (await panel.boundingBox())!;
    expect(box.height).toBeLessThanOrEqual(520);
    const hasScroll = await panel.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
    expect(hasScroll).toBe(false);
    await capture(panel, "view");
    const folder = page.locator('[data-session-folder="first"]');
    await expect(folder).toBeVisible();
    const grouping = panel.getByRole("radiogroup", { name: "Group by", exact: true });
    await grouping.getByRole("radio", { name: "None", exact: true }).click();
    await expect(folder).toHaveCount(0);
    await expect(page.locator('[data-session-card="virtual-0"]')).toBeVisible();
    await grouping.getByRole("radio", { name: "Folders", exact: true }).click();
    await expect(folder).toBeVisible();
    // Filter chips toggle in place, so several picks happen without reopening anything.
    await panel.getByRole("button", { name: "Archived", exact: true }).click();
    await panel.getByRole("button", { name: "Working", exact: true }).click();
    await expect(panel.getByRole("button", { name: "Archived", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(panel.getByText("2 active", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(view).toHaveAccessibleDescription("Filters active");
    await expect(view.locator("[data-session-filter-indicator]")).toBeVisible();
    await capture(header, "active-filter");
  });
}

test("View panel stays compact in both views, themes and widths", async ({ page }) => {
  const directory = path.resolve("temp/verification/wave6/sidebar-view-popover");
  await mkdir(directory, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const views = [
    { name: "project", query: "session-toolbar&virtual-folders&wide-workspace" },
    { name: "all-sessions", query: "global&wide-workspace" },
  ];
  for (const view of views)
    for (const theme of ["dark", "light"])
      for (const width of [1280, 800]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`/tests/browser/sessions/session-row-layout.html?${view.query}&${theme}`);
        await page.getByRole("button", { name: "View", exact: true }).click();
        const panel = page.getByRole("dialog", { name: "View", exact: true });
        // Folders are one choice; the All sessions groupings combine.
        await expect(
          panel.getByRole(view.name === "project" ? "radiogroup" : "group", { name: "Group by" }),
        ).toBeVisible();
        const shoot = async (state: string) => {
          const metrics = await panel.evaluate((el) => {
            const groupRows = [...el.querySelectorAll('[role="group"]')].map((group) => {
              const tops = [...group.querySelectorAll("button")].map((b) =>
                Math.round(b.getBoundingClientRect().top),
              );
              return {
                label: group.getAttribute("aria-label"),
                wrapped: tops.length > 1 && Math.max(...tops) - Math.min(...tops) > 4,
              };
            });
            return {
              height: Math.round(el.getBoundingClientRect().height),
              scrolls: el.scrollHeight > el.clientHeight + 1,
              wrappedGroups: groupRows.filter((g) => g.wrapped).map((g) => g.label),
            };
          });
          expect(metrics.scrolls).toBe(false);
          expect(metrics.wrappedGroups).toEqual([]);
          await panel.screenshot({
            path: path.join(directory, `${view.name}-${theme}-${width}-${state}.png`),
            animations: "disabled",
          });
        };
        await shoot("idle");
        await panel.getByRole("button", { name: "Working", exact: true }).click();
        await panel.getByRole("button", { name: "Archived", exact: true }).click();
        await expect(panel.getByRole("button", { name: "Clear filters" })).toBeVisible();
        await shoot("active");
        await panel.getByRole("button", { name: "Clear filters" }).click();
      }
});

test("folder appearance changes and resets the card background and icon", async ({ page }) => {
  const directory = path.resolve("temp/verification/session-folder-appearance");
  await mkdir(directory, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  // A busy machine loads a page slower than it answers an action.
  page.setDefaultNavigationTimeout(30_000);
  for (const theme of ["dark", "light"]) {
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/tests/browser/sessions/session-row-layout.html?virtual-folders&${theme}`);
      const folder = page.locator('[data-session-folder="first"]');
      await folder.locator("[data-folder-row]").click({ button: "right" });
      const menu = page.getByRole("menu", { name: "Folder actions" });
      await menu.getByRole("button", { name: "Color 3", exact: true }).click();
      const ground = folder.locator("[data-ground]");
      await expect(ground).toBeVisible();
      const paletteFill = await ground.evaluate((element) =>
        element.style.getPropertyValue("--action-host-ground"),
      );
      expect(paletteFill).toContain("18%");
      await menu.getByRole("checkbox", { name: "Group header", exact: true }).click();
      await menu.getByRole("button", { name: "Group header: Color", exact: true }).click();
      const picker = page.getByRole("dialog", { name: "Group header: Color", exact: true });
      await picker.getByRole("textbox", { name: "Hex color" }).fill("#35a891");
      await expect(ground).toHaveAttribute("style", /#35a891/);
      await page.mouse.click(width - 12, 12);
      await expect(picker).toBeHidden();
      await folder.locator("[data-folder-row]").click({ button: "right" });
      const iconDisclosure = menu.locator("summary").filter({ hasText: /^Icon$/ });
      await iconDisclosure.press("Enter");
      await expect(iconDisclosure).toHaveAttribute("aria-expanded", "true");
      await menu.getByRole("radio", { name: "Database / Analytics", exact: true }).click();
      await expect(page.locator('[data-session-folder="closed"] [data-ground]')).toHaveCount(0);
      await page.screenshot({ path: path.join(directory, `folder-menu-${theme}-${width}.png`) });
      await page.keyboard.press("Escape");
      await page.mouse.click(width - 12, 12);
      // The folder swaps its resting icon for a chevron during pointer interaction.
      await expect(
        folder.locator('[data-project-icon-label="Database / Analytics"]'),
      ).toBeVisible();
      await page.screenshot({ path: path.join(directory, `folder-card-${theme}-${width}.png`) });
      await folder.locator("[data-folder-row]").click({ button: "right" });
      await iconDisclosure.press("Space");
      await expect(iconDisclosure).toHaveAttribute("aria-expanded", "true");
      await menu.getByRole("button", { name: "Use default", exact: true }).click();
      await expect(folder.locator("[data-project-icon-label]")).toHaveCount(0);
      await menu.getByRole("checkbox", { name: "Group header", exact: true }).click();
      await expect(ground).toHaveAttribute("style", /18%/);
      await menu.getByRole("button", { name: "Color 1", exact: true }).click();
      await expect(ground).toHaveCount(0);
    }
  }
});

test("session appearance decorates only the saved row and can be reset", async ({ page }) => {
  const directory = path.resolve("temp/verification/project-session-tools");
  await mkdir(directory, { recursive: true });
  for (const theme of ["dark", "light"]) {
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/tests/browser/sessions/session-row-layout.html?session-outcomes&${theme}`);
      const row = page.locator('[data-session-card="owner-stopped"]');
      await expect(row).toBeVisible();
      await expect(row.getByText("Personal", { exact: true })).toHaveCount(0);
      await page.evaluate(() => {
        localStorage.setItem(
          "bycoda.sessionAppearance",
          JSON.stringify({
            "session:owner-stopped": { color: "#a65de8", tag: "personal", icon: "web" },
          }),
        );
        window.dispatchEvent(new Event("bycoda:session-appearance-changed"));
      });
      await expect(row.getByText("Personal", { exact: true })).toBeVisible();
      await expect(
        page.locator('[data-session-card="model-credits"]').getByText("Personal", { exact: true }),
      ).toHaveCount(0);
      await page.screenshot({ path: path.join(directory, `session-row-${theme}-${width}.png`) });
      await page.evaluate(() => {
        localStorage.removeItem("bycoda.sessionAppearance");
        window.dispatchEvent(new Event("bycoda:session-appearance-changed"));
      });
      await expect(row.getByText("Personal", { exact: true })).toHaveCount(0);
    }
  }
});
test("session rows distinguish stopped, limited and failed turns", async ({ page }) => {
  const directory = path.resolve("temp/verification/chat-stop-and-limits/rows");
  await mkdir(directory, { recursive: true });
  for (const theme of ["dark", "light"]) {
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/tests/browser/sessions/session-row-layout.html?session-outcomes&${theme}`);
      for (const [id, label, tone] of [
        ["owner-stopped", "Stopped", "neutral"],
        ["model-credits", "Limit reached", "warning"],
        ["real-failure", "Failed", "danger"],
      ]) {
        const row = page.locator(`[data-session-card="${id}"]`);
        await expect(
          row.locator(`[data-tone="${tone}"]`).getByText(label, { exact: true }),
        ).toBeVisible();
      }
      const activity = page.locator("[data-live-agents-list]");
      await expect(activity.getByText("Stopped", { exact: true })).toBeVisible();
      await expect(activity.getByText("Usage limit reached", { exact: true })).toBeVisible();
      const offsets = await activity.locator("[data-live-agent-status]").evaluateAll((badges) =>
        badges.map((badge) => {
          const content = badge.firstElementChild?.firstElementChild;
          const badgeRect = badge.getBoundingClientRect();
          const contentRect = content?.getBoundingClientRect();
          if (!contentRect) return { text: badge.textContent ?? "", delta: Number.NaN };
          const badgeCenter = badgeRect.top + badgeRect.height / 2;
          const contentCenter = contentRect.top + contentRect.height / 2;
          return {
            text: badge.textContent?.trim() ?? "",
            delta: Math.abs(contentCenter - badgeCenter),
          };
        }),
      );
      expect(offsets.length).toBeGreaterThanOrEqual(3);
      for (const entry of offsets) {
        expect(entry.delta, `vertical center offset for "${entry.text}"`).toBeLessThanOrEqual(1);
      }
      await page.screenshot({ path: path.join(directory, `${theme}-${width}.png`) });
    }
  }
});
for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`projectless remote machine marker in ${theme} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?projectless&projectless-remote&${theme}`,
    );
    const row = page.locator('[data-session-card="office-scratch"]');
    const marker = row.getByRole("img", { name: "Office", exact: true });
    const title = row.getByRole("button", { name: "Remote scratch conversation", exact: true });
    await expect(marker.locator("svg.lucide-server")).toBeVisible();
    await expect(row.getByText("Office", { exact: true })).toHaveCount(0);
    await expect(row.locator("[data-session-provider=codex]")).toBeVisible();
    const directory = path.resolve("temp/verification/projectless-machine-marker");
    await mkdir(directory, { recursive: true });
    await page.screenshot({ path: path.join(directory, `${theme}-${width}-rows.png`) });
    await title.focus();
    const detail = page.getByRole("tooltip");
    await expect(detail.getByText("Office", { exact: true })).toBeVisible();
    await expect(detail.getByRole("listitem")).toHaveText("Codex");
    await expect(title).toHaveAttribute("aria-describedby", (await detail.getAttribute("id"))!);
    await page.screenshot({ path: path.join(directory, `${theme}-${width}-detail.png`) });
    await title.press("Enter");
    await expect(page.getByLabel("Selected session")).toHaveText("office-scratch");
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`remote project and session markers in ${theme} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?remote-header&legacy-remote-label&global&wide&project-tooltip&${theme}`,
    );
    const project = page.locator(
      '[data-project-path="remote://fixture-office/fixture/bycoda"] [data-project-primary]',
    );
    await expect(project.locator("[data-truncate]").first()).toHaveText("bycoda");
    // The machine is marked by the connection dot on the logo; the server icon moved to the tooltip.
    await expect(project.getByRole("img", { name: "Connected", exact: true })).toBeVisible();
    const session = page.locator('[data-session-card="row-multi"]');
    // All sessions opens ungrouped, so the row leads with its project line.
    await expect(
      session.locator("[data-session-row-project]").getByText("bycoda", { exact: true }),
    ).toBeVisible();
    await expect(session.locator("[data-session-row-model]")).toBeVisible();
    const marker = session.getByRole("img", { name: "On another computer" });
    const directory = path.resolve("temp/verification/project-row-tooltip");
    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, "README.md"),
      "# Project and session detail tooltips\n\nIsolated Chromium fixture at 1280 and 800 px, in light and dark.\n",
    );
    await page.screenshot({ path: path.join(directory, `${theme}-${width}-rows.png`) });
    await project.hover();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip.getByText("bycoda", { exact: true })).toBeVisible();
    await expect(tooltip.getByText("Office Mac", { exact: true })).toBeVisible();
    await expect(tooltip.getByText("/fixture/bycoda", { exact: true })).toBeVisible();
    await expect(tooltip.getByText("Connected", { exact: true })).toBeVisible();
    await expect(tooltip.getByText("Working", { exact: true })).toBeVisible();
    await expect(tooltip.locator("svg.lucide-server")).toBeVisible();
    await expect(project).toHaveAttribute("aria-describedby", (await tooltip.getAttribute("id"))!);
    await page.screenshot({ path: path.join(directory, `${theme}-${width}-project.png`) });
    await project.focus();
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);

    await session.hover();
    await expect(marker.locator("svg.lucide-server")).toBeVisible();
    await expect(session.locator("[data-session-provider=codex]")).toBeVisible();
    await expect(tooltip).toContainText("Last activity");
    await expect(tooltip).toContainText("On another computer");
    await page.screenshot({ path: path.join(directory, `${theme}-${width}-session.png`) });

    await page.locator('[data-project-path="/fixture/demo-repo"] [data-project-primary]').hover();
    await expect(tooltip.getByText("/fixture/demo-repo", { exact: true })).toBeVisible();
  });
}

{
  const theme = "light";
  test(`compact projects menu shows a row detail in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 900 });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?remote-header&legacy-remote-label&project-tooltip&${theme}`,
    );
    await page.getByRole("button", { name: "Projects and groups", exact: true }).click();
    const project = page
      .locator("[data-project-navigation-flyout]")
      .locator(
        '[data-project-path="remote://fixture-office/fixture/bycoda"] [data-project-primary]',
      );
    await expect(project).toBeVisible();
    const tooltip = page.getByRole("tooltip").filter({ hasText: "/fixture/bycoda" });
    await expect(tooltip).toHaveCount(0);
    await project.hover();
    await expect(tooltip.getByText("Office Mac", { exact: true })).toBeVisible();
    await expect(tooltip.getByText("Working", { exact: true })).toBeVisible();
    const directory = path.resolve("temp/verification/project-row-tooltip");
    await mkdir(directory, { recursive: true });
    await page.screenshot({ path: path.join(directory, `${theme}-800-projects-menu.png`) });
  });

  test(`managed session mark in ${theme}`, async ({ page }) => {
    const directory = path.resolve("temp/verification/managed-session-mark");
    await mkdir(directory, { recursive: true });
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const surface of ["project", "global", "recent-row"]) {
      await page.goto(
        `/tests/browser/sessions/session-row-layout.html?managed&${theme}&${surface}`,
        { waitUntil: "domcontentloaded" },
      );
      const row =
        surface === "recent-row"
          ? page.getByRole("button", { name: /Sesli Asistan/ })
          : page.locator('[data-session-card="row-working"]');
      const mark = row.locator("[data-assistant-managed]");
      await expect(mark).toBeVisible();
      const label = (await mark.getAttribute("aria-label")) ?? "";
      expect(label).toMatch(/^(Managed session|Managed by .+)$/);
      await expect(mark.locator('[aria-hidden="true"]')).toHaveCSS("mask-image", /^url\(/);
      await row.screenshot({ path: path.join(directory, `${theme}-${surface}.png`) });
      // A row that renders again under the pointer drops the hover, and only a new one opens it.
      await expect(async () => {
        await page.mouse.move(0, 0);
        await mark.hover();
        await expect(page.getByRole("tooltip", { name: label, exact: true })).toBeVisible({
          timeout: 2_000,
        });
      }).toPass({ timeout: 15_000 });
    }
  });
}

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`projectless New session and overflow stay separate ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?projectless&${theme}${width === 1280 ? "&wide-workspace" : ""}`,
    );
    const header = page.locator("[data-workspace-header]");
    const title = header.getByRole("heading", { name: "Standalone chats", exact: true, level: 2 });
    const split = header.getByRole("group", { name: "New session", exact: true });
    const create = split.getByRole("button", { name: "New session", exact: true });
    const choose = split.getByRole("button", { name: "Choose project", exact: true });
    const more = header.getByRole("button", { name: "View", exact: true });
    await expect(title).toBeVisible();
    await expect(choose).toBeVisible();
    await expect(more.locator("svg")).toHaveCount(1);
    if (width === 1280)
      await expect(create.getByText("New session", { exact: true })).toBeVisible();
    const titleBox = (await title.boundingBox())!;
    const createBox = (await create.boundingBox())!;
    const chooseBox = (await choose.boundingBox())!;
    const moreBox = (await more.boundingBox())!;
    expect(titleBox.x + titleBox.width).toBeLessThan(createBox.x);
    expect(chooseBox.x - createBox.x - createBox.width).toBeLessThanOrEqual(1);
    expect(moreBox.x).toBeGreaterThan(chooseBox.x + chooseBox.width);

    const evidence = path.resolve("temp/verification/new-session-theme");
    await mkdir(evidence, { recursive: true });
    await header.screenshot({
      path: path.join(evidence, `${theme}-${width}-projectless-title.png`),
    });

    await more.click();
    const menu = page.getByRole("dialog", { name: "View", exact: true });
    await expect(menu.getByRole("button", { name: "Search sessions" })).toBeVisible();
    await expect(menu.getByRole("button", { name: "Choose project" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await choose.click();
    const dialog = page.getByRole("dialog", { name: "New session in" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(choose).toBeFocused();
    await create.click();
    await expect(page.getByRole("status", { name: "Created sessions" })).toHaveText("1");
  });

for (const { theme, width } of themeByWidth([1280, 800])) {
  const light = theme === "light";
  test(`workspace toolbar overflow ${light ? "light" : "dark"} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/sessions/session-row-layout.html?${light ? "light" : "dark"}`);
    const pane = page.locator('[data-side-pane="workspace"]');
    const header = pane.locator("[data-workspace-header]");
    await pane.evaluate((element) => element.style.setProperty("width", "520px", "important"));
    const expectedHeight = await header.evaluate(
      (element) => element.getBoundingClientRect().height,
    );
    await pane.evaluate((element) => element.style.setProperty("width", "270px", "important"));
    const directory = path.resolve("temp/verification/2026-11-17-workspace-overflow");
    await mkdir(directory, { recursive: true });
    await header.screenshot({
      path: path.join(directory, `${light ? "light" : "dark"}-${width}.png`),
    });
    expect(await header.evaluate((element) => element.getBoundingClientRect().height)).toBe(
      expectedHeight,
    );
    const more = header.getByRole("button", { name: "More actions", exact: true });
    const panel = page.getByRole("dialog", { name: "View", exact: true });
    await more.click();
    await expect(panel.getByRole("button", { name: "Search sessions", exact: true })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Select sessions", exact: true })).toBeVisible();
    await expect(panel.getByRole("group", { name: "Status", exact: true })).toBeVisible();
    await expect(panel.getByRole("radiogroup", { name: "Density" })).toBeVisible();
    await panel.screenshot({
      path: path.join(directory, `${light ? "light" : "dark"}-${width}-menu.png`),
    });
    await panel.getByRole("button", { name: "Search sessions", exact: true }).click();
    await expect(
      header.getByRole("combobox", { name: "Search sessions", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await more.click();
    await panel.getByRole("button", { name: "Select sessions", exact: true }).click();
    await expect(pane.getByRole("toolbar", { name: "Selected sessions" })).toBeVisible();
    await more.click();
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await header.getByRole("button", { name: "New session", exact: true }).click();
    await expect(page.getByLabel("Created sessions", { exact: true })).toHaveText("1");
    await pane.evaluate((element) => element.style.setProperty("width", "520px", "important"));
    await expect(header.getByRole("button", { name: "More actions", exact: true })).toBeHidden();
    await expect(
      header.getByRole("button", { name: "Search sessions", exact: true }),
    ).toBeVisible();
    await expect(header.getByRole("button", { name: "View", exact: true })).toBeVisible();
  });
}
for (const { theme, width } of themeByWidth([1280, 800])) {
  const light = theme === "light";
  test(`open session search fills the header row ${light ? "light" : "dark"} ${width}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/sessions/session-row-layout.html?${light ? "light" : "dark"}`);
    const pane = page.locator('[data-side-pane="workspace"]');
    const header = pane.locator("[data-workspace-header]");
    await pane.evaluate((element) => element.style.setProperty("width", "520px", "important"));
    const height = await header.evaluate((element) => element.getBoundingClientRect().height);
    await header.getByRole("button", { name: "Search sessions", exact: true }).click();
    await expect(
      header.getByRole("combobox", { name: "Search sessions", exact: true }),
    ).toBeFocused();
    const shell = header.locator("[data-expanded]");
    // The field used to stay at its three-button minimum while the row had free room.
    await expect
      .poll(() => shell.evaluate((element) => element.getBoundingClientRect().width))
      .toBeGreaterThan(180);
    expect(await header.evaluate((element) => element.getBoundingClientRect().height)).toBe(height);
    const directory = path.resolve("temp/verification/2026-11-27-sidebar-search-width");
    await mkdir(directory, { recursive: true });
    await header.screenshot({
      path: path.join(directory, `${light ? "light" : "dark"}-${width}.png`),
    });
  });
}
for (const [light, width, rail] of [
  [false, 1280, "compact"],
  [true, 800, "wide"],
  [false, 800, "hidden"],
] as const)
  test(`remote project header ${light ? "light" : "dark"} ${width} ${rail}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?remote-header&remote-settle&worktree-picker&wide-workspace&${light ? "light" : "dark"}${rail === "wide" ? "&wide" : rail === "hidden" ? "&no-rail" : ""}`,
    );
    const header = page.locator("[data-workspace-header]");
    await expect(header).toContainText("bycoda-cloud");
    await expect(header.getByText("Workspace", { exact: true })).toHaveCount(0);
    const machine = header.getByRole("button", {
      name: "Refresh sessions from Office Mac",
      exact: true,
    });
    await expect(machine).toBeVisible();
    await expect(machine).toBeEnabled();
    await machine.hover();
    await expect(page.getByRole("tooltip")).toContainText("Office Mac");
    await machine.click();
    await expect(machine).toBeEnabled();
    const picker = header.getByRole("button", { name: "Switch worktree" });
    await expect(picker).toContainText("2 worktrees");
    await expect(
      machine.locator("xpath=following::button[@aria-label='Switch worktree'][1]"),
    ).toBeVisible();
    await picker.click();
    const worktrees = page.getByRole("dialog", { name: "Worktrees" });
    await expect(worktrees.getByRole("option", { name: "All repositories" })).toHaveCount(0);
    await worktrees.getByRole("option", { name: /main/ }).click();
    await expect(picker).toContainText("2 worktrees");
  });
for (const { theme, width } of themeByWidth([1280, 800])) {
  const light = theme === "light";
  test(`virtual folder headers do not overlap sessions at ${width} ${light ? "light" : "dark"}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?virtual-folders&${light ? "light" : "dark"}`,
    );
    const list = page.locator("[data-session-list]").last();
    await expect(list.locator("[data-pinned-sessions]")).toBeVisible();
    await expect
      .poll(async () =>
        list.evaluate((element) => {
          const rows = Array.from(element.children).map((row) => row.getBoundingClientRect());
          return rows.every((row, index) => index === 0 || row.top >= rows[index - 1].bottom - 1);
        }),
      )
      .toBe(true);
    for (const selector of ["[data-session-folder]", "[data-pinned-sessions]"]) {
      await expect(list.locator(selector).first()).toHaveCSS("position", "absolute");
    }
    const output = path.resolve("temp/verification/2026-11-06-sidebar-overlap");
    await mkdir(output, { recursive: true });
    await page.screenshot({
      path: path.join(output, `${light ? "light" : "dark"}-${width}.png`),
    });
  });
}
test("sidebar glass retains selection and focus without main glass", async ({ page }) => {
  // The GitHub prompt group no longer lives in this sidebar (the footer owns feedback; the
  // joined-action glass and focus are covered by update-footer.spec.ts).
  // Reduced motion removes the pane's background transition, so computed colors are final
  // instead of the transition's start value on a slow runner.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/sessions/session-row-layout.html", {
    waitUntil: "domcontentloaded",
  });
  const row = page.locator('[data-session-card="row-multi"]');
  const sidebar = page.getByRole("complementary").first();
  await expect(row).toBeVisible();
  const alpha = (color: string) =>
    page.evaluate((value) => {
      const probe = document.createElement("canvas").getContext("2d")!;
      probe.fillStyle = value;
      probe.clearRect(0, 0, 1, 1);
      probe.fillRect(0, 0, 1, 1);
      return probe.getImageData(0, 0, 1, 1).data[3] / 255;
    }, color);
  const normal = await sidebar.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(await alpha(normal)).toBe(1);
  // The default sidebar opacity (1) makes glass visually opaque; use a translucent setting so
  // the sidebar's own glass fill is observable on every platform.
  await page.evaluate(() => {
    document.documentElement.classList.remove("glass-body", "theme-light");
    document.documentElement.classList.add("has-native-glass");
    document.documentElement.style.setProperty("--sidebar-opacity", "0.6");
  });
  const glass = await sidebar.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(await alpha(glass)).toBeCloseTo(0.6, 1);
  const selected = await row.evaluate((element) => getComputedStyle(element).backgroundImage);
  expect(selected).not.toBe("none");
  const main = page.getByRole("main");
  expect(await main.evaluate((element) => getComputedStyle(element).backgroundColor)).toMatch(
    /^(rgba\(0, 0, 0, 0\)|transparent)$/,
  );
  await row.getByRole("button").first().focus();
  await expect(row.getByRole("button").first()).toBeFocused();
  await page.emulateMedia({ forcedColors: "active" });
  await expect(row).toHaveCSS("outline-style", "solid");
});
test("selected and Pinned-section cards keep the project mark in the project header", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/sessions/session-row-layout.html?virtual-folders", {
    waitUntil: "domcontentloaded",
  });
  const mark = (id: string) =>
    page.locator(`[data-session-card="${id}"] [data-session-project-mark]`);
  const pinned = page.locator('[data-session-card="virtual-5"]');
  await expect(pinned).toBeVisible();
  await page.mouse.move(5, 5);
  await expect(mark("virtual-5")).toHaveCount(0);
  await pinned.locator("[data-session-select]").click();
  await expect(pinned).toHaveAttribute("data-selected", "true");
  await page.mouse.move(5, 5);
  await expect(mark("virtual-5")).toHaveCount(0);
  await pinned.hover();
  await expect(mark("virtual-5")).toHaveCount(0);
  await expect(pinned.getByRole("button", { name: "Unpin", exact: true })).toHaveCSS(
    "opacity",
    "1",
  );
});
for (const density of ["compact", "detailed"]) {
  for (const light of [false, true]) {
    test(`inline title rename density ${density} in ${light ? "light" : "dark"}`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 800, height: 800 });
      await page.goto(
        `/tests/browser/sessions/session-row-layout.html?density=${density}&${light ? "light" : "dark"}`,
        { waitUntil: "domcontentloaded" },
      );
      const row = page.locator('[data-session-card="row-working"]');
      const select = row.locator("[data-session-select]");
      await select.focus();
      await select.press("F2");
      const input = row.getByRole("textbox", { name: "Name", exact: true });
      await expect(input).toBeFocused();
      await page.mouse.move(760, 760);
      expect(await row.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
        true,
      );
      await mkdir(titleEvidence, { recursive: true });
      await page.screenshot({
        path: path.join(titleEvidence, `${light ? "light" : "dark"}-800-${density}-rename.png`),
      });
      await input.fill("Keep original title");
      await input.press("Escape");
      await expect(row).toContainText("Emir: 7/24 Sesli Asistan ve İş Takibi");
    });
  }
}
for (const { theme, width } of themeByWidth([1280, 800])) {
  const light = theme === "light";
  test(`title rename and regenerate at ${width} in ${light ? "light" : "dark"}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/tests/browser/sessions/session-row-layout.html?${light ? "light" : "dark"}`, {
      waitUntil: "domcontentloaded",
    });
    const row = page.locator('[data-session-card="row-working"]');
    await expect(row).toBeVisible({ timeout: 90_000 });
    await expect(row).toHaveCSS("display", "flex");
    await expect(row).toHaveCSS("flex-direction", "column");
    await expect(row).toHaveCSS("align-items", "stretch");
    await row.click({ button: "right" });
    const menu = page.getByRole("menu");
    const rename = menu.getByRole("menuitem", { name: "Rename", exact: false });
    const regenerate = menu.getByRole("menuitem", { name: "Regenerate title", exact: true });
    await expect(regenerate).toBeVisible();
    const renameBox = await rename.boundingBox();
    const regenerateBox = await regenerate.boundingBox();
    expect(regenerateBox!.y).toBeGreaterThanOrEqual(renameBox!.y + renameBox!.height);
    await mkdir(titleEvidence, { recursive: true });
    await page.screenshot({
      path: path.join(titleEvidence, `${light ? "light" : "dark"}-${width}-menu.png`),
    });
    await rename.click();
    const input = row.getByRole("textbox", { name: "Name", exact: true });
    await expect(input).toBeFocused();
    await page.mouse.move(width - 20, 760);
    await expect(row.locator("[data-session-row-header]")).toContainText("Working");
    await expect(row.locator("[data-session-row-branch]")).toContainText("feature/voice");
    expect(
      await input.evaluate(
        (element: HTMLInputElement) =>
          element.selectionStart === 0 && element.selectionEnd === element.value.length,
      ),
    ).toBe(true);
    expect(await row.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
      true,
    );
    await page.screenshot({
      path: path.join(titleEvidence, `${light ? "light" : "dark"}-${width}-rename.png`),
    });
    await input.fill("An edited title");
    await input.press("Enter");
    await expect(row).toContainText("An edited title");
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Regenerate title", exact: true }).click();
    await expect(row).toContainText("Restore Draft Editing in Recovered Sessions");
    await expect(page.getByRole("status", { name: "Selected session", exact: true })).toHaveText(
      "",
    );
  });
}
for (const { theme, width } of themeByWidth([1280, 800])) {
  const light = theme === "light";
  test(`session identity, pin and providers at ${width} in ${light ? "light" : "dark"}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/tests/browser/sessions/session-row-layout.html${light ? "?light" : ""}`, {
      waitUntil: "domcontentloaded",
      timeout: 15000,
    });
    const row = page.locator('[data-session-card="row-multi"]');
    await expect(row).toBeVisible({ timeout: 90_000 });
    const title = row.locator("[data-session-select]");
    const branch = row.locator("[data-session-row-branch]");
    const providers = row.locator("[data-session-row-model]");
    await expect(row).not.toHaveAttribute("data-ground");
    await expect(title).toContainText("Design System Clarity Review");
    await expect(title).not.toContainText("codex ·");
    await expect(branch).toContainText("main");
    await expect(row.locator("[data-session-row-project]")).toHaveCount(0);
    const [titleBox, branchBox, providerBox] = await Promise.all([
      title.boundingBox(),
      branch.boundingBox(),
      providers.boundingBox(),
    ]);
    expect(titleBox!.y + titleBox!.height).toBeLessThanOrEqual(branchBox!.y + 1);
    expect(providerBox!.x).toBeGreaterThan(branchBox!.x + branchBox!.width);
    const activeProvider = row.locator('[data-session-provider][data-provider-active="true"]');
    await expect(row.locator("[data-session-provider]")).toHaveCount(2);
    await expect(row.locator('[data-session-provider="codex"]')).toHaveAttribute(
      "data-provider-active",
      "false",
    );
    await expect(activeProvider).toHaveCount(1);
    await expect(activeProvider).toHaveAttribute("data-session-provider", "claude");
    const pin = row.getByRole("button", { name: "Pin", exact: true });
    await row.hover();
    await pin.click();
    await expect(page.getByRole("status", { name: "Pin operations" })).toHaveText("1");
    await expect(page.getByRole("status", { name: "Selected session" })).toHaveText("");
    await expect(row.getByRole("button", { name: "Unpin", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await title.focus();
    const detail = page
      .locator('[role="tooltip"]')
      .filter({ hasText: "Design System Clarity Review" });
    await expect(detail).toBeVisible();
    await expect(detail).toContainText("Last activity");
    await expect(detail).not.toContainText("Sonnet");
    await expect(detail).toContainText("Codex");
    expect(await row.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    expect(
      await page
        .locator('[data-session-card="row-long"]')
        .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
    ).toBe(true);
    await mkdir(evidence, { recursive: true });
    await page.screenshot({
      path: path.join(evidence, `${light ? "light" : "dark"}-${width}-detail.png`),
    });
    await page.keyboard.press("Escape");
    await title.evaluate((node) => (node as HTMLElement).blur());
    await page.mouse.move(width - 20, 760);
    await expect(detail).not.toBeVisible();
    await page.screenshot({
      path: path.join(evidence, `${light ? "light" : "dark"}-${width}-rows.png`),
    });
    await row.hover();
    await expect(detail).toBeVisible();
    await page.setViewportSize({ width: width - 1, height: 800 });
    await expect(detail).not.toBeVisible();
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`ordered provider disclosure in ${theme} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?density=detailed&handoff-gallery&${theme}`,
    );
    const row = page.locator('[data-session-card="row-multi"]');
    const footer = row.locator("[data-session-row-model]");
    await expect(row).not.toContainText("18m 39s");
    const marks = footer.locator("[data-session-provider]");
    expect(
      await marks.evaluateAll((items) =>
        items.map((item) => item.getAttribute("data-session-provider")),
      ),
    ).toEqual(["cursor", "codex", "grok", "claude"]);
    await expect(row.locator("[data-session-row-model]")).toHaveCSS("filter", "none");
    await expect(marks.first()).toHaveCSS("filter", "grayscale(1)");
    await expect(marks.last()).toHaveCSS("filter", "none");
    await expect(
      footer.locator('[data-session-provider][data-provider-active="true"]'),
    ).toHaveCount(1);
    await expect(footer.locator("button")).toHaveCount(0);
    for (const mark of await footer.locator("[data-session-provider]").all()) {
      await expect(mark).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    }
    await row.locator("[data-session-select]").focus();
    const tooltip = page.getByRole("tooltip").filter({ hasText: "Design System Clarity Review" });
    await expect(tooltip).toBeVisible();
    // The current provider shows the model the submitted turn ran on in place of its name; its
    // icon keeps the provider name for screen readers.
    await expect(tooltip.locator("ol li")).toHaveText([
      "Claude Opus 5.5",
      "Grok Build",
      "Codex",
      "Cursor",
      "Codex",
      "Claude Code",
    ]);
    await expect(tooltip).toContainText("18m 39s worked");
    await expect(tooltip).not.toContainText("Sonnet");
    await expect(tooltip.locator('[data-provider-active="true"]')).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    const directory = path.resolve("temp/verification/session-provider-marks");
    await mkdir(directory, { recursive: true });
    await page.screenshot({ path: path.join(directory, `${theme}-${width}-provider-history.png`) });
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();
  });
}

for (const theme of ["light", "dark"]) {
  for (const width of [1280, 800]) {
    test(`working time stays in details across midnight in ${theme} at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.clock.install({ time: new Date(2026, 11, 16, 23, 59, 30) });
      await page.goto(
        `/tests/browser/sessions/session-row-layout.html?global&group=none&density=detailed&work-time&handoff-gallery&${theme}`,
      );
      const row = page.locator('[data-session-card="row-multi"]');
      await expect(row.locator("[data-session-row-project]")).toContainText(/[23]m$/);
      await expect(row).not.toContainText("18m 39s");
      await expect(row).not.toHaveAttribute("data-selected");
      await expect(row.locator("[data-session-row-model]")).toHaveCSS("filter", "none");
      await expect(
        page.locator('[data-session-card="row-old"] [data-session-row-activity]'),
      ).toHaveCount(0);
      const directory = path.resolve("temp/verification/session-provider-marks");
      await mkdir(directory, { recursive: true });
      await page.screenshot({ path: path.join(directory, `${theme}-${width}-working-time.png`) });
      await row.hover();
      await expect(page.getByRole("tooltip")).toContainText("18m 39s worked");
      await page.mouse.move(width - 10, 760);
      await page.clock.fastForward(35_000);
      await expect(row).not.toContainText("18m 39s");
      await row.locator("[data-session-select]").focus();
      await expect(page.getByRole("tooltip")).toContainText("18m 39s worked");
    });
  }
}

for (const density of ["compact", "standard", "detailed"]) {
  test(`${density} shows interrupted warning`, async ({ page }) => {
    await page.goto(`/tests/browser/sessions/session-row-layout.html?density=${density}`, {
      waitUntil: "domcontentloaded",
    });
    await expect(page.locator('[data-session-card="row-multi"]')).toContainText("Interrupted");
  });
}

test("global and recent lists show interrupted warning", async ({ page }) => {
  await page.goto("/tests/browser/sessions/session-row-layout.html?global", {
    waitUntil: "domcontentloaded",
  });
  await expect(page.locator('[data-session-card="row-multi"]')).toContainText("Interrupted");
  await page.goto("/tests/browser/sessions/session-row-layout.html?recent-row", {
    waitUntil: "domcontentloaded",
  });
  await expect(
    page.getByRole("button", { name: /Design System Clarity Review.*Interrupted/i }),
  ).toBeVisible();
});

for (const density of ["compact", "detailed"]) {
  test(`${density} keeps row titles and provider identity within the sidebar`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 800, height: 800 });
    await page.goto(`/tests/browser/sessions/session-row-layout.html?density=${density}`, {
      waitUntil: "domcontentloaded",
      timeout: 15000,
    });
    const row = page.locator('[data-session-card="row-long"]');
    await expect(row).toBeVisible({ timeout: 90_000 });
    await expect(row.locator("[data-session-select]")).toContainText(
      "A deliberately very long conversation title",
    );
    await expect(row.locator("[data-session-provider]")).toHaveCount(1);
    expect(await row.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await mkdir(evidence, { recursive: true });
    await page.screenshot({ path: path.join(evidence, `dark-800-${density}.png`) });
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  const light = theme === "light";
  test(`Last Sessions keeps global list and targets selected checkout at ${width} ${light ? "light" : "dark"}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 800 });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?global&${light ? "light" : "dark"}`,
      {
        waitUntil: "domcontentloaded",
      },
    );
    const demo = page.locator('[data-session-card="row-demo"]');
    await expect(demo).toBeVisible();
    await expect(demo).toHaveAttribute("data-ground");
    // All sessions opens across all time, so the older conversation is listed too.
    await expect(page.locator('[data-session-card="row-old"]')).toBeVisible();
    const main = page.locator('[data-session-card="row-multi"]');
    await expect(main).toBeVisible();
    await expect(main).toHaveAttribute("data-ground");
    await demo.locator("[data-session-select]").click();
    await expect(page.getByRole("status", { name: "Selected Git checkout" })).toHaveText(
      "/fixture/demo-repo-worktree",
    );
    await expect(page.getByRole("status", { name: "Last Sessions mode" })).toHaveText("true");
    await expect(main).toBeVisible();
    await main.locator("[data-session-select]").focus();
    const detail = page
      .locator('[role="tooltip"]')
      .filter({ hasText: "Design System Clarity Review" });
    await expect(detail).toBeVisible();
    await mkdir(evidence, { recursive: true });
    await page.screenshot({
      path: path.join(evidence, `${light ? "light" : "dark"}-${width}-global-detail.png`),
    });
    await page.keyboard.press("Escape");
    await main.locator("[data-session-select]").evaluate((node) => (node as HTMLElement).blur());
    await page.mouse.move(width - 10, 750);
    const tabs = page.locator('aside [role="tablist"][aria-label="Workspace"]');
    await tabs.getByRole("tab", { name: /^Changes(,|$)/ }).click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            window as unknown as { __fixtureGitCalls: { command: string; cwd: string }[] }
          ).__fixtureGitCalls.some(
            (call) =>
              call.command === "git_diff_index" && call.cwd === "/fixture/demo-repo-worktree",
          ),
        ),
      )
      .toBe(true);
    await expect(page.getByText("No uncommitted changes", { exact: true })).toBeVisible();
    await expect(page.getByText("This view could not be displayed", { exact: true })).toHaveCount(
      0,
    );
    await page.screenshot({
      path: path.join(evidence, `${light ? "light" : "dark"}-${width}-global-changes.png`),
    });
    await tabs.getByRole("tab", { name: /^Sessions(,|$)/ }).click();
    await expect(demo).toBeVisible();
    await main.locator("[data-session-select]").click();
    await expect(page.getByRole("status", { name: "Selected Git checkout" })).toHaveText(
      "/fixture/bycoda",
    );
    await expect(page.getByRole("status", { name: "Last Sessions mode" })).toHaveText("true");
    await expect(demo).toBeVisible();
    await page.mouse.move(width - 10, 750);
    await page.screenshot({
      path: path.join(evidence, `${light ? "light" : "dark"}-${width}-global-list.png`),
    });
  });
}

test("compact Last Sessions button opens workspace", async ({ page }) => {
  await page.goto("/tests/browser/sessions/session-row-layout.html", {
    waitUntil: "domcontentloaded",
  });
  await page.getByRole("button", { name: "All sessions", exact: true }).click();
  await expect(page.locator('[data-session-card="row-demo"]')).toBeVisible();
  await expect(page.getByRole("status", { name: "Last Sessions mode" })).toHaveText("true");
});

for (const light of [false, true]) {
  test(`global empty/loading/error states preserve truthful rows in ${light ? "light" : "dark"}`, async ({
    page,
  }) => {
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 800 });
      for (const state of ["empty", "loading", "error"]) {
        await page.goto(
          `/tests/browser/sessions/session-row-layout.html?global&${state}&${light ? "light" : "dark"}`,
          { waitUntil: "domcontentloaded" },
        );
        if (state === "empty")
          await expect(page.getByText("No sessions", { exact: true })).toBeVisible();
        if (state === "loading")
          await expect(page.getByRole("status", { name: "Loading…" })).toBeVisible();
        if (state === "error") {
          await expect(page.getByRole("alert")).toContainText("Couldn’t load sessions");
          await expect(page.locator('[data-session-card="row-demo"]')).toBeVisible();
          await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
        }
        await page.screenshot({
          path: path.join(evidence, `${light ? "light" : "dark"}-${width}-global-${state}.png`),
        });
      }
    }
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  const light = theme === "light";
  test(`expanded rail Last Sessions opens and project choice exits ${width} ${light ? "light" : "dark"}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?wide&rail-header&${light ? "light" : "dark"}`,
      {
        waitUntil: "domcontentloaded",
      },
    );
    const lastSessions = page
      .getByRole("button", { name: "All sessions", exact: true })
      .filter({ hasText: /^All sessions$/ });
    await lastSessions.click();
    await expect(lastSessions).toHaveAttribute("aria-current", "page");
    const header = page.locator("[data-rail-section-header]").filter({ has: lastSessions });
    const toggle = header.getByRole("button", { name: "All sessions", expanded: true });
    const count = header.getByRole("button", { name: /^Sessions shown:/ });
    const options = header.getByRole("button", { name: "All sessions section options" });
    await expect(toggle).toBeVisible();
    await expect(count).toBeVisible();
    const headerEvidence = path.resolve("temp/verification/last-sessions-header");
    const capture = (state: string) =>
      header.screenshot({
        path: path.join(headerEvidence, `${light ? "light" : "dark"}-${width}-${state}.png`),
      });
    await count.hover();
    await capture("selected-hover");
    await expect(header).not.toHaveCSS("background-image", "none");
    for (const control of [lastSessions, toggle, count, options]) {
      await control.hover();
      await expect(control).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    }
    await lastSessions.focus();
    await page.keyboard.press("Tab");
    await expect(count).toBeFocused();
    await expect(count).toHaveCSS("outline-style", "solid");
    await expect(count).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await capture("keyboard-focus");
    await page.keyboard.press("Enter");
    await expect(count).toHaveAttribute("aria-expanded", "true");
    await expect(count).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-session-card="row-demo"]')).toBeVisible();
    await expect(page.getByRole("status", { name: "Last Sessions mode" })).toHaveText("true");
    await page.screenshot({
      path: path.join(evidence, `${light ? "light" : "dark"}-${width}-wide-navigation.png`),
    });
    const project = page.locator('[data-project-path="/fixture/bycoda"] button').first();
    await project.click();
    await expect(page.getByRole("status", { name: "Last Sessions mode" })).toHaveText("false");
    await expect(page.locator('[data-session-card="row-demo"]')).toHaveCount(0);
    await expect(page.locator('[data-session-card="row-multi"]')).not.toHaveAttribute(
      "data-ground",
    );
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  const light = theme === "light";
  test(`recent row exposes no pin and preserves title and age at ${width} ${light ? "light" : "dark"}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?recent-row&${light ? "light" : "dark"}&${width === 800 ? "narrow" : "normal"}`,
      { waitUntil: "domcontentloaded" },
    );
    const row = page.getByRole("listitem").first();
    const open = row.locator("button").first();
    const age = open.locator(".tabular-nums").last();
    await open.hover();
    await expect(row.getByRole("button", { name: /Pin session|Unpin session/ })).toHaveCount(0);
    await expect(age).toBeVisible();
    expect(await row.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await open.focus();
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menuitem", { name: /^(Pin|Unpin)$/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    const recentEvidence = path.resolve("temp/verification/2026-11-11-last-sessions");
    await mkdir(recentEvidence, { recursive: true });
    await page.screenshot({
      path: path.join(recentEvidence, `${light ? "light" : "dark"}-${width}-recent.png`),
    });
    await open.click();
    await expect(page.getByRole("status", { name: "Pin operations" })).toHaveText("0");
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  const light = theme === "light";
  test(`Last Sessions new session asks for project at ${width} ${light ? "light" : "dark"}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?global&${width === 1280 ? "wide" : "compact"}&${light ? "light" : "dark"}`,
      { waitUntil: "domcontentloaded" },
    );
    // Last Sessions has no current project, so its new-session action is the project choice.
    const create = page.getByRole("button", { name: "New session", exact: true });
    await create.click();
    const dialog = page.getByRole("dialog", { name: "New session in" });
    const search = dialog.getByRole("combobox", { name: "Search projects" });
    await expect(search).toBeFocused();
    // Options: "Standalone chats" (default folder) plus the two fixture projects.
    await expect(dialog.getByRole("option")).toHaveCount(3);
    await expect(page.getByRole("status", { name: "Created sessions" })).toHaveText("0");
    const evidence = path.resolve("temp/verification/new-session-button");
    await mkdir(evidence, { recursive: true });
    await page.screenshot({
      path: path.join(evidence, `${light ? "light" : "dark"}-${width}-project-picker.png`),
    });
    await search.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(create).toBeFocused();
    await expect(page.getByRole("status", { name: "Created sessions" })).toHaveText("0");
    await create.click();
    await search.fill("no-such-project");
    await expect(dialog.getByRole("option")).toHaveCount(0);
    await search.press("Enter");
    await expect(page.getByRole("status", { name: "Created sessions" })).toHaveText("0");
    await search.fill("demo");
    await expect(dialog.getByRole("option")).toHaveCount(1);
    await search.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("status", { name: "Created sessions" })).toHaveText("1");
    await expect(page.getByRole("status", { name: "Created project" })).toHaveText(
      "/fixture/demo-repo",
    );
    await expect(page.getByRole("status", { name: "Last Sessions mode" })).toHaveText("true");
  });
  test(`workspace New session split button at ${width} ${light ? "light" : "dark"}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?${width === 1280 ? "wide&wide-workspace" : "compact"}&${light ? "light" : "dark"}`,
      { waitUntil: "domcontentloaded" },
    );
    const header = page.locator("[data-workspace-header]");
    const create = header.getByRole("button", { name: "New session", exact: true });
    // The split button's arrow opens the project chooser directly: its only action.
    const choose = header.getByRole("button", { name: "Choose project", exact: true });
    const dialog = page.getByRole("dialog", { name: "New session in" });
    await expect(choose).toHaveAttribute("aria-haspopup", "dialog");
    await choose.click();
    await expect(dialog).toBeVisible();
    await expect(page.getByRole("menu", { name: "Session actions" })).toHaveCount(0);
    const search = dialog.getByRole("combobox", { name: "Search projects" });
    await expect(search).toBeFocused();
    const evidence = path.resolve("temp/verification/new-session-theme");
    await mkdir(evidence, { recursive: true });
    const label = `${light ? "light" : "dark"}-${width}`;
    await page.screenshot({ path: path.join(evidence, `${label}-workspace-project-picker.png`) });
    await search.press("Escape");
    await expect(choose).toBeFocused();
    const labelText = create.getByText("New session", { exact: true });
    // The label collapses into the icon at the compact width (the width-reserving ghost stays).
    const createWidth = (await create.boundingBox())!.width;
    if (width === 1280) {
      await expect(labelText).toBeVisible();
      expect(createWidth).toBeGreaterThan(80);
    } else expect(createWidth).toBeLessThan(48);
    const icon = create.locator("svg");
    await expect(icon).toBeVisible();
    await expect(icon).toHaveAttribute("stroke", "currentColor");
    await expect(icon).toHaveCSS(
      "stroke",
      await create.evaluate((button) => getComputedStyle(button).color),
    );
    const expectTrailing = async () => {
      const headerBounds = (await header.boundingBox())!;
      const disclosureBounds = (await choose.boundingBox())!;
      const endGap =
        headerBounds.x + headerBounds.width - disclosureBounds.x - disclosureBounds.width;
      expect(endGap).toBeGreaterThanOrEqual(0);
      expect(endGap).toBeLessThanOrEqual(8);
    };
    await expectTrailing();
    await expect(create).toHaveAttribute("data-button-hierarchy", "ghost");
    await expect(choose).toHaveAttribute("data-button-hierarchy", "ghost");
    await expect(create).toHaveAttribute("data-button-tone", "accent");
    await expect(choose).toHaveAttribute("data-button-tone", "accent");
    await expect(create).not.toHaveCSS("border-start-start-radius", "0px");
    await expect(choose).not.toHaveCSS("border-start-end-radius", "0px");
    await choose.blur();
    await page.mouse.move(0, 0);
    await header.screenshot({ path: path.join(evidence, `${label}-workspace-header.png`) });
    await choose.focus();
    await choose.press("Enter");
    await expect(search).toBeFocused();
    await search.press("Escape");
    await expect(choose).toBeFocused();
    await create.click({ button: "right" });
    await expect(search).toBeFocused();
    await search.fill("demo");
    await search.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("status", { name: "Created project" })).toHaveText(
      "/fixture/demo-repo",
    );
    await expect(page.getByRole("status", { name: "Selected Git checkout" })).toHaveText(
      "/fixture/demo-repo",
    );
    await page.getByRole("tab", { name: "Explorer", exact: true }).click();
    await expect(header.locator("[data-session-tools]")).toHaveCount(0);
    await expectTrailing();
    await page.mouse.move(0, 0);
    await header.screenshot({ path: path.join(evidence, `${label}-explorer-header.png`) });
  });
}

test("new session accepts explicit current project and preserves project-local direct creation", async ({
  page,
}) => {
  await page.goto("/tests/browser/sessions/session-row-layout.html?global", {
    waitUntil: "domcontentloaded",
  });
  await page.getByRole("button", { name: "New session", exact: true }).click();
  await page.getByRole("option", { name: /^bycoda/ }).click();
  await expect(page.getByRole("status", { name: "Created sessions" })).toHaveText("1");
  await expect(page.getByRole("status", { name: "Created project" })).toHaveText("/fixture/bycoda");
  await expect(page.getByRole("status", { name: "Last Sessions mode" })).toHaveText("true");
  await page.goto("/tests/browser/sessions/session-row-layout.html", {
    waitUntil: "domcontentloaded",
  });
  await page.getByRole("button", { name: "New session", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("status", { name: "Created sessions" })).toHaveText("1");
});

test("new session retains selector and error when selected project becomes unavailable", async ({
  page,
}) => {
  await page.goto("/tests/browser/sessions/session-row-layout.html?global&create-error", {
    waitUntil: "domcontentloaded",
  });
  await page.getByRole("button", { name: "New session", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New session in" });
  await dialog.getByRole("option", { name: /^demo-repo/ }).click();
  await expect(dialog.getByText("Could not create session.", { exact: true })).toBeVisible();
  // The raw reason waits behind the shared Details control.
  await dialog.getByRole("button", { name: /^Details/ }).click();
  await expect(page.getByRole("dialog", { name: /^Details/ })).toContainText(
    "This project is no longer available.",
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("status", { name: "Created sessions" })).toHaveText("0");
  await expect(dialog.getByRole("combobox")).toBeEnabled();
});

test("All sessions applies the time filter to pinned and settled conversations", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(
    "/tests/browser/sessions/session-row-layout.html?global&global-time&wide-workspace",
  );
  const panel = page.locator("[data-session-list-panel]");
  await expect(panel.locator('[data-session-card="row-demo"]')).toBeVisible();
  // All sessions opens across all time by default, so older pinned and settled conversations appear immediately.
  await expect(panel.locator('[data-session-card="old-pin"]')).toBeVisible();
  await expect(panel.getByText("Settled", { exact: true })).toBeVisible();
  const view = page.getByRole("dialog", { name: "View", exact: true });
  const time = view.getByRole("radiogroup", { name: "Time", exact: true });
  const pickTime = async (label: string) => {
    await time.getByRole("radio", { name: label, exact: true }).click();
  };
  await page.getByRole("button", { name: "View", exact: true }).click();
  await expect(time.getByRole("radio", { name: "All time", exact: true })).toBeChecked();
  await pickTime("Last 7 days");
  await expect(view).toBeVisible();
  await expect(panel.getByText("Pinned", { exact: true })).toHaveCount(0);
  await expect(panel.getByText("Settled", { exact: true })).toHaveCount(0);
  await pickTime("All time");
  await view.getByRole("button", { name: "Settled", exact: true }).click();
  await expect(panel.locator('[data-session-card="old-settled"]')).toBeVisible();
  await pickTime("Last 7 days");
  await expect(panel.locator('[data-session-card="old-settled"]')).toHaveCount(0);
});

test("No project moves independently and keeps its new rail position after reload", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const url = "/tests/browser/sessions/session-row-layout.html?wide&rail-header";
  await page.goto(url);
  const rail = page.locator(".bycoda-project-rail");
  const noProject = rail.getByRole("button", { name: "Standalone chats", exact: true });
  const projects = rail.getByRole("button", { name: "Projects", exact: true });
  await expect(noProject).toBeVisible();
  const belowProjects = () =>
    noProject.evaluate((button) => {
      const header = [...button.closest(".bycoda-project-rail")!.querySelectorAll("button")].find(
        (item) => item.textContent?.trim() === "Projects",
      )!;
      return Boolean(header.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
  await expect(projects).toBeVisible();
  expect(await belowProjects()).toBe(false);
  await noProject.press("Alt+ArrowDown");
  await expect.poll(belowProjects).toBe(true);
  await page.reload();
  await expect.poll(belowProjects).toBe(true);
  await noProject.click();
  await expect(page.getByRole("heading", { name: "Standalone chats", exact: true })).toBeVisible();
});

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`idle session time yields to row actions in ${theme} at ${width}px`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/tests/browser/sessions/session-row-layout.html?local-bulk-settle&${theme}`);
    const row = page.locator('[data-session-card="row-long"]');
    const header = row.locator("[data-session-row-header]");
    const time = header.getByText(/^(59m|1h)$/);
    const actions = header.locator("[data-session-row-actions]");
    const yieldSlot = header.locator("[data-session-time-yield]");
    const evidence = path.resolve("temp/verification/sidebar-row-actions");
    const name = `${theme}-${width}`;
    await mkdir(evidence, { recursive: true });
    await page.mouse.move(width - 10, 760);
    await expect(time).toBeVisible();
    const timeBox = await time.boundingBox();
    expect(timeBox).not.toBeNull();
    // Resting idle rows must not reserve action width ahead of the timestamp.
    expect((await actions.boundingBox())!.width).toBe(0);
    expect((await yieldSlot.boundingBox())!.width).toBeLessThan(48);
    await row.screenshot({ path: path.join(evidence, `${name}-rest.png`) });

    await row.hover();
    await expect(yieldSlot).toHaveCSS("clip-path", "inset(50%)", { timeout: 1500 });
    await row.screenshot({ path: path.join(evidence, `${name}-hover.png`) });
    for (const label of [/^Settle /, /^Archive /, /^Delete /]) {
      await expect(actions.getByRole("button", { name: label })).toBeVisible();
    }
    const actionBox = (await actions.boundingBox())!;
    // The time yields; the actions take the row's trailing edge while it yields.
    const rowBox = (await row.boundingBox())!;
    expect(actionBox.x + actionBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
    expect(actionBox.x + actionBox.width).toBeGreaterThan(rowBox.x + rowBox.width - 24);

    await page.mouse.move(width - 10, 760);
    await expect(yieldSlot).toHaveCSS("clip-path", "none");
    expect((await actions.boundingBox())!.width).toBe(0);
    await row.locator("[data-session-select]").focus();
    await expect(yieldSlot).toHaveCSS("clip-path", "inset(50%)");
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`session tooltip hierarchy and resting title width in ${theme} at ${width}px`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/tests/browser/sessions/session-row-layout.html?${theme}`);
    const directory = path.resolve("temp/verification/tooltip-and-title-clarity");
    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, "README.md"),
      "# Tooltip hierarchy and resting title width verification\n\nIsolated session-row-layout browser fixture. Captures resting rows, hovered rows, and the session detail tooltip in dark and light themes at 1280px and 800px.\n",
    );
    const row = page.locator('[data-session-card="row-multi"]');
    const actions = row.locator("[data-session-row-actions]");
    const select = row.locator("[data-session-select]");
    const statusLabel = row.locator(".session-row-status-label");
    await page.mouse.move(width - 10, 760);
    await expect(row).toBeVisible();
    // Resting non-idle rows collapse hidden hover actions so the title is not truncated early.
    expect((await actions.boundingBox())!.width).toBe(0);
    const selectBox = (await select.boundingBox())!;
    const statusBox = (await statusLabel.boundingBox())!;
    // Only the status icon and header flex gap sit between the title and status label at rest.
    expect(statusBox.x - (selectBox.x + selectBox.width)).toBeLessThan(28);
    await row.screenshot({ path: path.join(directory, `row-rest-${theme}-${width}.png`) });

    await row.hover();
    expect((await actions.boundingBox())!.width).toBeGreaterThan(30);
    await row.screenshot({ path: path.join(directory, `row-hover-${theme}-${width}.png`) });

    await select.focus();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toBeVisible();
    await expect(tooltip.locator("p").first()).toHaveAttribute("data-tone", "primary");
    const termColor = await tooltip
      .locator("dt")
      .first()
      .evaluate((el) => getComputedStyle(el).color);
    const valueColor = await tooltip
      .locator("dd")
      .first()
      .evaluate((el) => getComputedStyle(el).color);
    expect(termColor).not.toBe(valueColor);
    const providersHeading = tooltip.getByText("Providers", { exact: true });
    await expect(providersHeading).toHaveAttribute("data-tone", "muted");
    const providerTexts = tooltip.locator("ol li [data-tone]");
    await expect(providerTexts.first()).toHaveAttribute("data-tone", "primary");
    if ((await providerTexts.count()) > 1) {
      await expect(providerTexts.nth(1)).toHaveAttribute("data-tone", "muted");
    }
    await page.screenshot({ path: path.join(directory, `tooltip-${theme}-${width}.png`) });
  });
}

for (const density of ["standard", "detailed"]) {
  for (const { theme, width } of themeByWidth([1280, 800])) {
    const light = theme === "light";
    test(`session row space ${density} at ${width} in ${light ? "light" : "dark"}`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 800 });
      await page.goto(
        `/tests/browser/sessions/session-row-layout.html?density=${density}&${light ? "light" : "dark"}`,
        { waitUntil: "domcontentloaded" },
      );
      const row = page.locator('[data-session-card="row-working"]');
      const header = row.locator("[data-session-row-header]");
      const title = row.locator("[data-session-select]");
      const branch = row.locator("[data-session-row-branch]");
      const providers = row.locator("[data-session-row-model]");
      const archive = header.getByRole("button", { name: /^Archive / });
      const remove = header.getByRole("button", { name: /^Delete / });
      await expect(row).toBeVisible();
      await expect(header.locator("[data-session-row-actions]")).toHaveCount(1);
      await expect(archive).toHaveCount(1);
      await expect(remove).toHaveCount(1);
      await expect(branch.locator("svg")).toHaveCount(1);
      await expect(branch).toContainText("feature/voice");
      await expect(header).toContainText("Working");
      const pin = header.getByRole("button", { name: "Pin", exact: true });
      await expect(pin).toHaveCount(1);
      await expect(header.getByRole("button", { name: "Pin", exact: true })).toHaveCount(1);
      const icon = providers.locator("svg, img").first();
      await expect(icon).toBeVisible();

      await page.mouse.move(width - 20, 760);
      await expect(row.locator("[data-session-project-mark]")).toHaveCount(0);
      await expect(row.locator("[data-session-row-activity]")).toHaveCount(
        density === "detailed" ? 1 : 0,
      );
      const resting = await Promise.all([
        title.boundingBox(),
        branch.boundingBox(),
        providers.boundingBox(),
      ]);
      const spaceEvidence = path.resolve("temp/verification/session-row-rollout/desktop");
      await mkdir(spaceEvidence, { recursive: true });
      await writeFile(
        path.join(spaceEvidence, "README.md"),
        "# Session row space verification\n\nIsolated session-row-layout browser fixture. Captures cover standard/detailed density, light/dark themes, and 1280/800 viewports. Resting and hover captures exercise header actions and stable title/footer geometry. No live provider, native installation, or remote acceptance is established. Reuse by running session-row-layout.spec.ts with the session row space test filter.\n",
      );
      const captureName = `${light ? "light" : "dark"}-${width}-${density}`;
      await row.screenshot({ path: path.join(spaceEvidence, `${captureName}-rest.png`) });

      const checkStableContent = async () => {
        const current = await Promise.all([
          title.boundingBox(),
          branch.boundingBox(),
          providers.boundingBox(),
        ]);
        for (let index = 0; index < current.length; index += 1) {
          expect(current[index]).not.toBeNull();
          expect(resting[index]).not.toBeNull();
          for (const dimension of ["x", "y", "width", "height"] as const) {
            if (index === 0 && dimension === "width") continue;
            expect(current[index]![dimension]).toBeCloseTo(resting[index]![dimension], 1);
          }
        }
        const [headerBox, archiveBox, deleteBox, titleBox] = await Promise.all([
          header.boundingBox(),
          archive.boundingBox(),
          remove.boundingBox(),
          title.boundingBox(),
        ]);
        expect(archiveBox!.y).toBeGreaterThanOrEqual(headerBox!.y);
        expect(
          Math.abs(deleteBox!.y + deleteBox!.height / 2 - titleBox!.y - titleBox!.height / 2),
        ).toBeLessThan(4);
        expect(archiveBox!.x + archiveBox!.width).toBeLessThanOrEqual(deleteBox!.x + 1);
        await expect(header).toContainText("Working");
        for (const candidate of [row, page.locator('[data-session-card="row-long"]')]) {
          expect(await candidate.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(
            true,
          );
        }
      };
      await row.hover();
      await expect(pin).toHaveCSS("opacity", "1");
      await expect(archive).toHaveCSS("opacity", "1");
      await expect(remove).toHaveCSS("opacity", "1");
      await checkStableContent();
      await row.screenshot({ path: path.join(spaceEvidence, `${captureName}-hover.png`) });
      await page.mouse.move(width - 20, 760);
      await archive.focus();
      await expect(archive).toBeFocused();
      await expect(remove).toHaveCSS("opacity", "1");
      await checkStableContent();
    });
  }
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  const light = theme === "light";
  test(`status words collapse on interaction at ${width} in ${light ? "light" : "dark"}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/tests/browser/sessions/session-row-layout.html?${light ? "light" : "dark"}`, {
      waitUntil: "networkidle",
    });
    const row = page.locator('[data-session-card="row-multi"]');
    const label = row.locator(".session-row-status-label");
    const header = row.locator("[data-session-row-header]");
    await page.mouse.move(width - 20, 760);
    await expect(label).toHaveText("Interrupted");
    const resting = await label.boundingBox();
    expect(resting!.width).toBeGreaterThan(30);
    const output = path.resolve("temp/verification/2026-11-04-session-status-icons");
    await mkdir(output, { recursive: true });
    await writeFile(
      path.join(output, "README.md"),
      "Current-source fixture: status words collapse on hover/focus, retain accessible text and restore on exit. Light/dark, 1280/800. No installed/native acceptance.",
    );
    await row.screenshot({
      path: path.join(output, `${light ? "light" : "dark"}-${width}-rest.png`),
    });
    await row.hover();
    await expect(label).toHaveCSS("clip-path", "inset(50%)");
    expect((await label.boundingBox())!.width).toBe(1);
    await expect(header.locator("svg").last()).toBeVisible();
    await expect(header).toContainText("Interrupted");
    await row.screenshot({
      path: path.join(output, `${light ? "light" : "dark"}-${width}-hover.png`),
    });
    await page.mouse.move(width - 20, 760);
    await expect(label).toHaveCSS("clip-path", "none");
    await row.getByRole("button", { name: /^Archive / }).focus();
    await expect(label).toHaveCSS("clip-path", "inset(50%)");
    await row.getByRole("button", { name: /^Archive / }).evaluate((element) => element.blur());
    await expect(label).toHaveCSS("clip-path", "none");
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  const light = theme === "light";
  test(`two session rows remain unobscured at ${width} in ${light ? "light" : "dark"}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 800 });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?two-rows&${light ? "light" : "dark"}`,
      { waitUntil: "networkidle" },
    );
    const rows = page.locator("[data-session-card]");
    await expect(rows).toHaveCount(2);
    const scroller = page.locator(".sidebar-session-scroll");
    expect(await scroller.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(
      true,
    );
    const last = rows.last();
    await expect(last.locator("[data-session-row-branch]")).toBeVisible();
    await expect(last.locator("[data-session-row-model]")).toBeVisible();
    expect(await scroller.evaluate((element) => getComputedStyle(element, "::after").content)).toBe(
      "none",
    );
    const output = path.resolve("temp/verification/2026-11-04-session-list-last-row");
    await mkdir(output, { recursive: true });
    await writeFile(
      path.join(output, "README.md"),
      "Current-source two-row sidebar fixture. Verifies no overflow and no trailing layer obscures the final branch/provider row. Light/dark at 1280/800. No native installation acceptance.",
    );
    await page.mouse.move(width - 20, 760);
    await scroller.screenshot({
      path: path.join(output, `${light ? "light" : "dark"}-${width}.png`),
    });
  });
}

const statusEvidence = path.resolve("temp/verification/waiting-status");
for (const { theme, width } of themeByWidth([1280, 800])) {
  const light = theme === "light";
  test(`waiting rows show Waiting, working rows show Working at ${width} ${light ? "light" : "dark"}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 700 });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?statuses&${light ? "light" : "dark"}`,
    );
    for (const id of ["status-wait-delegated", "status-wait-pr"]) {
      const status = page.locator(`[data-session-card="${id}"] [data-session-working-status]`);
      await expect(status).toHaveAttribute("data-session-waiting", "");
      await expect(status).toContainText("Waiting");
    }
    // The turn's own background commands (and subagents) still run: that is work.
    for (const id of ["status-working", "status-wait-commands"]) {
      const working = page.locator(`[data-session-card="${id}"] [data-session-working-status]`);
      await expect(working).toContainText("Working");
      await expect(working).not.toHaveAttribute("data-session-waiting", "");
    }
    await expect(
      page.locator('[data-session-card="status-wait-commands"] [data-session-working-status]'),
    ).toHaveAttribute("aria-label", /Background commands running: 2/);
    await expect(
      page.locator('[data-session-card="status-wait-pr"] [data-session-working-status]'),
    ).toHaveAttribute("aria-label", /owner\/repo#12/);
    await mkdir(statusEvidence, { recursive: true });
    await page.screenshot({
      path: path.join(statusEvidence, `${light ? "light" : "dark"}-${width}.png`),
    });
  });
}

const settleEvidence = path.resolve("temp/verification/2026-11-08-session-settle");
test("local Settle moves the row with the Host reply held and restores it on refusal", async ({
  page,
}) => {
  await page.goto("/tests/browser/sessions/session-row-layout.html?local-bulk-settle");
  const row = page.locator('[data-session-card="row-multi"]');
  await row.locator("[data-session-select]").hover();
  const button = row.getByRole("button", { name: /^Settle / });
  await expect(button).toBeVisible();
  await page.evaluate(() => {
    const host = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (
            command: string,
            args?: { method?: string },
            options?: unknown,
          ) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    host.invoke = (command, args, options) => {
      if (command !== "remote_request" || args?.method !== "sessions.lifecycle.settle")
        return invoke(command, args, options);
      document.documentElement.dataset.settlePending = "true";
      return new Promise((_, reject) => {
        document.addEventListener(
          "refuse-settle-in-fixture",
          () => reject(new Error("Host refused")),
          { once: true },
        );
      });
    };
  });
  await button.click();
  await expect(page.locator("html")).toHaveAttribute("data-settle-pending", "true");
  await expect(row).toHaveCount(0);
  await expect(page.locator("[data-settled-sessions]")).toBeVisible();
  await expect(page.getByText("Saving…", { exact: true })).toHaveCount(0);
  await page.evaluate(() => document.dispatchEvent(new Event("refuse-settle-in-fixture")));
  await expect(row).toBeVisible();
  await expect(page.locator("[data-settled-sessions]")).toHaveCount(0);
});
test("bulk Settle includes all 258 selected remote conversations", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    "/tests/browser/sessions/session-row-layout.html?remote-header&remote-settle&bulk-large",
  );
  const row = page.locator('[data-session-card="office-session"]');
  const select = row.locator("[data-session-select]");
  await select.hover();
  await expect(row.getByRole("button", { name: /^Settle / })).toBeVisible();
  await select.click({ modifiers: ["ControlOrMeta"] });
  const toolbar = page.getByRole("toolbar", { name: "Selected sessions" });
  await toolbar.getByRole("button", { name: "Select all", exact: true }).click();
  await expect(toolbar).toContainText("258 selected");
  await select.click({ button: "right" });
  await page
    .getByRole("menu", { name: "258 selected session actions" })
    .getByRole("menuitem", { name: "Settle", exact: true })
    .click();
  await expect(page.locator("[data-settled-sessions]")).toHaveAttribute(
    "data-section-collapsed",
    "",
  );
  await expect(page.locator("[data-session-card]")).toHaveCount(0);
});
for (const [remote, theme, width] of [
  [false, "light", 800],
  [true, "dark", 1280],
] as const) {
  test(`bulk Settle and Un-settle via toolbar, menu and row on ${remote ? "remote" : "local"} Host (${theme} ${width})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const fixture = remote ? "remote-header&remote-settle&bulk" : "local-bulk-settle";
    const [first, second, unselected] = (
      remote
        ? ["office-session", "office-second", "office-third"]
        : ["row-multi", "row-long", "row-working"]
    ).map((id) => page.locator(`[data-session-card="${id}"]`));
    const selectFirst = first.locator("[data-session-select]");
    const settle = first.getByRole("button", { name: /^Settle / });
    const toolbar = page.getByRole("toolbar", { name: "Selected sessions" });
    for (const action of ["menu", "row", "toolbar"] as const) {
      await page.goto(`/tests/browser/sessions/session-row-layout.html?${fixture}&${theme}`);
      await selectFirst.hover();
      await expect(settle).toBeVisible();
      await selectFirst.click({ modifiers: ["ControlOrMeta"] });
      await second.locator("[data-session-select]").click({ modifiers: ["ControlOrMeta"] });
      await expect(toolbar).toContainText("2 selected");
      if (action === "toolbar") {
        const barSettle = toolbar.getByRole("button", { name: "Settle selected", exact: true });
        await expect(barSettle).toBeVisible();
        await barSettle.click();
      } else if (action === "menu") {
        await selectFirst.click({ button: "right" });
        const menuSettle = page
          .getByRole("menu", { name: "2 selected session actions" })
          .getByRole("menuitem", { name: "Settle", exact: true });
        await expect(menuSettle).toBeVisible();
        await menuSettle.click();
      } else {
        await selectFirst.hover();
        await settle.click();
      }
      const shelf = page.locator("[data-settled-sessions]");
      await expect(first).toHaveCount(0);
      await expect(second).toHaveCount(0);
      await expect(unselected).toBeVisible();
      await shelf.getByRole("button").first().click();
      await expect(first).toBeVisible();
      await expect(second).toBeVisible();
      if (action === "toolbar") {
        await first.locator("[data-session-select]").click({ modifiers: ["ControlOrMeta"] });
        await second.locator("[data-session-select]").click({ modifiers: ["ControlOrMeta"] });
        const barUnsettle = toolbar.getByRole("button", {
          name: "Un-settle selected",
          exact: true,
        });
        await expect(barUnsettle).toBeVisible();
        await barUnsettle.click();
        await expect(shelf).toHaveCount(0);
        await expect(first).toBeVisible();
        await expect(second).toBeVisible();
      } else {
        await shelf.getByRole("button").first().click();
      }
    }
  });
}
for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`bulk selection bar stays structured and shows Settle and Un-settle (${theme} ${width})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/sessions/session-row-layout.html?local-bulk-settle&${theme}`);
    const pane = page.locator('[data-side-pane="workspace"]');
    const first = page.locator('[data-session-card="row-multi"]');
    const second = page.locator('[data-session-card="row-long"]');
    const third = page.locator('[data-session-card="row-working"]');
    const toolbar = page.getByRole("toolbar", { name: "Selected sessions" });
    await first.locator("[data-session-select]").hover();
    await expect(first.getByRole("button", { name: /^Settle / })).toBeVisible();
    await first.locator("[data-session-select]").click({ modifiers: ["ControlOrMeta"] });
    await second.locator("[data-session-select]").click({ modifiers: ["ControlOrMeta"] });
    await expect(toolbar).toContainText("2 selected");
    const barSettle = toolbar.getByRole("button", { name: "Settle selected", exact: true });
    await expect(barSettle).toBeVisible();
    // Bulk actions sit on a single non-wrapping row inside the pane.
    const actionsRow = toolbar.locator("[data-session-bulk-actions]");
    const actionBoxes = await actionsRow.locator("button").evaluateAll((buttons) =>
      buttons.map((button) => {
        const rect = button.getBoundingClientRect();
        return { top: Math.round(rect.top), right: Math.round(rect.right) };
      }),
    );
    const paneRight = await pane.evaluate((el) => Math.round(el.getBoundingClientRect().right));
    expect(new Set(actionBoxes.map((box) => box.top)).size).toBe(1);
    expect(Math.max(...actionBoxes.map((box) => box.right))).toBeLessThanOrEqual(paneRight);
    const evidence = path.resolve("temp/verification/2026-12-09-bulk-settle-bar");
    await mkdir(evidence, { recursive: true });
    await pane.screenshot({ path: path.join(evidence, `bulk-bar-${theme}-${width}.png`) });
    // Settle the 2 rows, expand shelf, select settled + active (mixed) -> both Settle and Un-settle show.
    await barSettle.click();
    const shelf = page.locator("[data-settled-sessions]");
    await shelf.getByRole("button").first().click();
    await first.locator("[data-session-select]").click({ modifiers: ["ControlOrMeta"] });
    await third.locator("[data-session-select]").click({ modifiers: ["ControlOrMeta"] });
    await expect(
      toolbar.getByRole("button", { name: "Settle selected", exact: true }),
    ).toBeVisible();
    await expect(
      toolbar.getByRole("button", { name: "Un-settle selected", exact: true }),
    ).toBeVisible();
    if (width === 1280) {
      await pane.screenshot({ path: path.join(evidence, `bulk-bar-mixed-${theme}-${width}.png`) });
    }
    await toolbar.getByRole("button", { name: "Un-settle selected", exact: true }).click();
    await expect(
      toolbar.getByRole("button", { name: "Un-settle selected", exact: true }),
    ).toHaveCount(0);
    await expect(
      toolbar.getByRole("button", { name: "Settle selected", exact: true }),
    ).toBeVisible();
  });
}
for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`remote project Settle and Un-settle ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?remote-header&remote-settle&${theme}`,
    );
    const row = page.locator('[data-session-card="office-session"]');
    const open = row.locator("[data-session-select]");
    const settle = row.getByRole("button", { name: "Settle Remote project conversation" });
    const shelf = page.locator("[data-settled-sessions]");
    await expect(row).toBeVisible();
    await open.hover();
    await expect(settle).toBeVisible();
    const evidence = path.resolve("temp/verification/remote-project-settle");
    await mkdir(evidence, { recursive: true });
    await open.click({ button: "right" });
    const menu = page.getByRole("menu", { name: "Session actions" });
    await expect(menu.getByRole("menuitem", { name: "Settle", exact: true })).toBeVisible();
    await page.screenshot({ path: path.join(evidence, `${theme}-${width}-menu.png`) });
    await menu.getByRole("menuitem", { name: "Settle", exact: true }).click();
    await expect(row).toHaveCount(0);
    await expect(shelf).toContainText("Settled");
    await shelf.getByRole("button").first().click();
    await open.hover();
    const undo = row.getByRole("button", { name: "Un-settle Remote project conversation" });
    await expect(undo).toBeVisible();
    await page.screenshot({ path: path.join(evidence, `${theme}-${width}-shelf.png`) });
    await undo.click();
    await expect(shelf).toHaveCount(0);
    await expect(row).toBeVisible();
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  const light = theme === "light";
  test(`settled sessions file on a collapsed Settled group at ${width} ${light ? "light" : "dark"}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 700 });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?settled&${light ? "light" : "dark"}`,
    );
    const shelf = page.locator("[data-settled-sessions]");
    await expect(shelf).toContainText("Settled");
    await expect(shelf).toHaveAttribute("data-section-collapsed", "");
    await expect(page.locator('[data-session-card="row-long"]')).toHaveCount(0);
    await expect(page.locator('[data-session-card="row-working"]')).toBeVisible();
    await mkdir(settleEvidence, { recursive: true });
    const name = `${light ? "light" : "dark"}-${width}`;
    await page.screenshot({ path: path.join(settleEvidence, `${name}-collapsed.png`) });
    await shelf.getByRole("button").first().click();
    await expect(shelf).not.toHaveAttribute("data-section-collapsed", "");
    await expect(page.locator('[data-session-card="row-long"]')).toBeVisible();
    await page.screenshot({ path: path.join(settleEvidence, `${name}-open.png`) });
  });
}

// Starts dark so the dark 1280 run keeps the full row-actions walk and light 800 the plain settle.
for (const { theme, width } of themeByWidth([1280, 800], "dark")) {
  test(`Last sessions grouping and sort ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?global&${theme}${width === 1280 ? "&wide-workspace" : ""}`,
    );
    const list = page.locator("[data-session-list]");
    const rows = list.locator("[data-session-card]");
    const view = page.getByRole("button", { name: "View", exact: true });
    const menu = page.getByRole("dialog", { name: "View", exact: true });
    const grouping = menu.getByRole("group", { name: "Group by", exact: true });
    const project = grouping.getByRole("button", { name: "Project", exact: true });
    const state = grouping.getByRole("button", { name: "Status", exact: true });
    const sort = menu.getByRole("radiogroup", { name: "Sort", exact: true });
    const screenshot = (mode: string) =>
      page.screenshot({
        path: `temp/verification/all-sessions-refresh/${theme}-${width}-${mode}.png`,
        animations: "disabled",
      });

    // All sessions opens ungrouped and newest first.
    await expect(rows.first()).toHaveAttribute("data-session-card", "row-multi");
    const openView = async () => {
      const trigger = (await view.isVisible())
        ? view
        : page.getByRole("button", { name: "More actions", exact: true });
      await trigger.click();
    };
    const heading = page.getByRole("heading", { name: "All sessions", exact: true });
    await openView();
    await expect(
      menu.getByRole("radiogroup", { name: "Time", exact: true }).getByRole("radio", {
        name: "All time",
        exact: true,
      }),
    ).toBeChecked();
    for (const option of [project, state])
      await expect(option).toHaveAttribute("aria-pressed", "false");
    const hasScroll = await menu.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
    expect(hasScroll).toBe(false);
    await screenshot("filters");
    // Inbox (no grouping) is the default; switching to Project folds each project under its header.
    await project.click();
    await expect(project).toHaveAttribute("aria-pressed", "true");
    // The project with live work leads the one with newer idle activity.
    await expect(list.locator("[data-global-project-group]")).toHaveText([/bycoda/, /demo-repo/]);
    await screenshot("project-menu");

    // Status joins Project; turning Project off leaves the status sections.
    await state.click();
    await expect(project).toHaveAttribute("aria-pressed", "true");
    await expect(list.locator("[data-global-project-group]")).toHaveCount(2);
    await project.click();
    await expect(state).toHaveAttribute("aria-pressed", "true");
    const stateOrder = [/^Working/, /^Interrupted/, /^Idle/];
    await expect(list.getByRole("heading")).toHaveText(stateOrder);
    // Interrupted and Working each have one row. Only Idle has multiple dates.
    await expect(rows.nth(2)).toHaveAttribute("data-session-card", "row-demo");
    await expect(sort.getByRole("radio", { name: "Newest first" })).toBeChecked();
    await screenshot("state-sort");
    await sort.getByRole("radio", { name: "Oldest first" }).click();
    await expect(list.getByRole("heading")).toHaveText(stateOrder);
    await expect(rows.nth(2)).toHaveAttribute("data-session-card", "row-old");
    await menu.getByRole("button", { name: "Working", exact: true }).click();
    await expect(menu.getByText("1 active", { exact: true })).toBeVisible();
    await menu.getByRole("button", { name: "Clear filters", exact: true }).click();
    await state.click();
    await expect(list.getByRole("heading")).toHaveCount(0);
    // Oldest first orders only the rows after the recent problem and the running session.
    await expect(rows.first()).toHaveAttribute("data-session-card", "row-multi");
    await expect(rows.nth(1)).toHaveAttribute("data-session-card", "row-working");
    await expect(rows.nth(2)).toHaveAttribute("data-session-card", "row-old");
    await heading.click();
    await expect(menu).toBeHidden();
    await rows.nth(1).locator("[data-session-select]").click();
    await expect(page.getByRole("status", { name: "Selected session" })).toHaveText("row-working");
  });

  test(`global Last sessions row actions ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?global&global-settle&${theme}`,
      {
        waitUntil: "domcontentloaded",
      },
    );
    const row = page.locator('[data-session-card="row-demo"]');
    const open = row.locator("[data-session-select]");
    await expect(row).toBeVisible();
    await expect(row.getByRole("button", { name: /^Archive / })).toBeAttached();
    await expect(row.getByRole("button", { name: /^Delete / })).toBeAttached();
    await page.screenshot({
      path: `temp/verification/last-sessions-actions/${theme}-${width}-rest.png`,
      animations: "disabled",
    });
    await open.hover();
    await open.focus();
    await open.press("Shift+F10");
    const menu = page.getByRole("menu", { name: "Session actions" });
    await expect(menu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Settle", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await open.click({ button: "right" });
    await expect(menu.getByRole("menuitem", { name: "Archive" })).toBeVisible();
    for (const label of [
      /^Pin$/,
      /^Rename/,
      /^Regenerate title$/,
      /^Copy$/,
      /^Link GitHub issue or PR/,
      /^Remind me$/,
      /^Select$/,
    ]) {
      await expect(menu.getByRole("menuitem", { name: label })).toBeVisible({ timeout: 3000 });
    }
    await page.screenshot({
      path: `temp/verification/last-sessions-actions/${theme}-${width}-menu.png`,
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await open.click();
    await expect(page.getByRole("status", { name: "Selected session" })).toHaveText("row-demo");
    await expect(page.getByRole("status", { name: "Pin operations" })).toHaveText("0");
    if (theme === "dark" && width === 1280) {
      const otherRow = page.locator('[data-session-card="row-multi"]');
      // Return to the other project while keeping the global list open.
      await otherRow.locator("[data-session-select]").click();
      expect(await page.getByRole("status", { name: "Selected session" }).textContent()).toBe(
        "row-multi",
      );
      const openMenu = () => open.click({ button: "right" });
      const item = (name: string | RegExp) => menu.getByRole("menuitem", { name });
      await openMenu();
      await item(/^Pin$/).click();
      await expect(page.getByRole("status", { name: "Pin operations" })).toHaveText("1");
      await openMenu();
      await expect(item(/^Unpin$/)).toBeVisible();
      await item(/^Rename/).click();
      const title = row.getByRole("textbox", { name: "Name" });
      await title.fill("Renamed from Last sessions");
      await title.press("Enter");
      await expect(row).toContainText("Renamed from Last sessions");
      await openMenu();
      await item(/^Regenerate title$/).click();
      await expect(row).toContainText("Restore Draft Editing in Recovered Sessions");
      await openMenu();
      await item(/^Copy$/).click();
      await expect(page.getByRole("menuitem", { name: "Copy session link" })).toBeVisible();
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.getByRole("menuitem", { name: /^Bycoda session ID$/i }).click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("row-demo");
      await openMenu();
      await item(/^Link GitHub issue or PR/).click();
      const dialog = page.getByRole("dialog", { name: "Link GitHub issue or PR" });
      await dialog.getByRole("combobox").fill("https://github.com/example/demo/issues/42");
      await dialog.getByRole("button", { name: "Link", exact: true }).click();
      await expect(row).toContainText("#42");
      await openMenu();
      await item(/^Remind me$/).click();
      await page.getByRole("menuitem", { name: /^In 1 hour/ }).click();
      await expect(page.getByRole("status", { name: "Reminder target" })).toHaveText("row-demo");
      await openMenu();
      await item(/^Select$/).click();
      await expect(row).toHaveAttribute("data-session-selected", "true");
      await otherRow.locator("[data-session-select]").click();
      await expect(page.getByRole("toolbar", { name: "Selected sessions" })).toContainText(
        "2 selected",
      );
      await expect(page.getByRole("status", { name: "Selected session" })).toHaveText("row-multi");
      await page.getByRole("button", { name: "Clear", exact: true }).click();
    }
    await open.click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Settle", exact: true }).click();
    if (theme === "dark" && width === 1280) {
      // Pinned above, so the settled row keeps its place in the Pinned block.
      await expect(row).toHaveCount(1);
    } else {
      // Settled rows move to the collapsed Settled shelf instead of leaving the list.
      await expect(row).toHaveCount(0);
      await expect(page.locator("[data-settled-sessions]")).toBeVisible();
    }
  });
}

// Runtime layout contracts for the sidebar session and project rows inside a real 320 px pane
// (the sidebar becomes the pane), in both themes at both window sizes. Destination identity stays:
// the row that lives on another machine keeps naming it at the narrow width.
for (const { theme, width } of PANE_MATRIX)
  test(`sidebar rows keep their layout contracts in a 320px pane ${theme} ${width}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?remote-header&legacy-remote-label&global&wide&${theme}`,
    );
    const pane = '[role="complementary"], aside';
    await expect(page.locator('[data-session-card="row-multi"]')).toBeVisible();
    await openPane(page, { theme, width, pane });
    await expectLayoutContracts(page, {
      surface: "sidebar project and session rows (320px pane)",
      root: pane,
      // The Sessions, Explorer and Changes tabs form one segmented control.
      joined: '[role="tablist"]',
      allow: {
        overflow: [
          {
            selector: "[data-sidebar-scroll], [data-session-list-scroll]",
            reason: "The row list is the sidebar's own vertical scroller.",
          },
        ],
        gap: [
          {
            selector:
              '[aria-label="More actions"], [aria-label="Choose project"], [aria-label="Search sessions"], [aria-label="View"], [aria-label="New session"]',
            reason: "The header's icon actions sit flush: each hit area carries its own padding.",
          },
        ],
      },
    });
    await page.locator('[data-session-select="row-multi"]').focus();
    await expect(
      page
        .locator('[data-session-card="row-multi"]')
        .getByRole("img", { name: "On another computer" }),
      "the remote session still names its destination at 320px",
    ).toBeVisible();
  });

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`Last sessions loads every project at once and stays windowed ${theme} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?global&group=project&paged&${theme}${width === 1280 ? "&wide-workspace" : ""}`,
    );
    const panel = page.locator("[data-session-list-panel]");
    const headers = panel.locator("[data-global-project-group]");
    const loaded = page.getByRole("status", { name: "Loaded rows" });
    const loadedCount = async () => Number(await loaded.textContent());
    const screenshot = (step: string) =>
      page.screenshot({
        path: `temp/verification/last-sessions-paging/${theme}-${width}-${step}.png`,
        animations: "disabled",
      });

    // Active conversations load up front without per-project scroll loaders; the windowed list
    // mounts only the rows near the viewport.
    // Headers carry status marks only; a project total next to the spinner read as a working count.
    await expect(headers.first()).toContainText("p01");
    await expect(headers.first()).not.toContainText("75");
    await expect.poll(loadedCount).toBe(3000);
    await expect(panel.locator("[data-session-list-loader]")).toHaveCount(0);
    const mounted = () => panel.locator("[data-session-card]").count();
    expect(await mounted(), "only rows near the viewport mount").toBeLessThan(200);
    await screenshot("initial");

    for (const step of ["scroll-1", "scroll-2", "scroll-3"]) {
      await panel.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
      await expect(panel.locator("[data-session-list-loader]"), step).toHaveCount(0);
      expect(await loadedCount(), `${step} loads no more rows`).toBe(3000);
      expect(await mounted(), `${step} keeps the list windowed`).toBeLessThan(200);
      await screenshot(step);
    }
    // Each project group caps its visible tail until expanded; expanding the last project reveals its oldest conversation.
    const lastTail = panel.locator("[data-global-project-tail]").last().getByRole("button");
    await expect(lastTail).toBeVisible();
    await lastTail.click();
    await panel.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
    await expect(panel.locator('[data-session-card="paged-2999"]')).toBeVisible();
  });
}

{
  const theme = "light";
  test(`Last sessions keeps a collapsed project loaded without loaders ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?global&group=project&paged&paged-slow&wide-workspace&${theme}`,
    );
    const panel = page.locator("[data-session-list-panel]");
    const loadedBy = async () =>
      JSON.parse(
        (await page.getByRole("status", { name: "Loaded rows" }).getAttribute("data-by-project"))!,
      ) as Record<string, number>;
    const first = panel.locator('[data-global-project-group="project:/fixture/p01"]');
    const second = panel.locator('[data-global-project-group="project:/fixture/p02"]');
    await expect(panel.locator('[data-session-card="paged-0"]')).toBeVisible();
    await first.click();
    // The collapsed project hides its rows and no project shows a loader; every project stays loaded.
    await expect(panel.locator("[data-session-list-loader]")).toHaveCount(0);
    await expect(second).toBeVisible();
    await expect(panel.locator('[data-session-card="paged-0"]')).toHaveCount(0);
    expect((await loadedBy())["/fixture/p01"]).toBe(75);
    expect((await loadedBy())["/fixture/p02"]).toBe(75);
    await page.screenshot({
      path: `temp/verification/last-sessions-paging/${theme}-1280-collapsed.png`,
      animations: "disabled",
    });
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`All sessions by status and date keeps active work in view in ${theme} at ${width}px`, async ({
    page,
  }) => {
    const directory = path.resolve("temp/verification/all-sessions-sections");
    await mkdir(directory, { recursive: true });
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const fixture = `/tests/browser/sessions/session-row-layout.html?statuses&with-history&session-outcomes&density=detailed&wide-workspace&${theme}`;
    await page.goto(`${fixture}&global&group=state`);
    const panel = page.locator("[data-session-list-panel]");
    const capture = (state: string) =>
      page
        .locator("[data-workspace-sidebar], .bycoda-sidebar")
        .last()
        .screenshot({ path: path.join(directory, `${theme}-${width}-${state}.png`) });
    const header = (key: string) =>
      panel.locator(`[data-global-section="${key}"] [data-folder-row]`);
    await expect(header("state:working")).toHaveAttribute("aria-expanded", "true");
    // The header names the state, so its rows do not repeat it.
    await expect(
      panel.locator('[data-session-card="status-working"] .session-working-label'),
    ).toHaveCount(0);
    // Every session's state is in the list, so the Activity summary steps aside.
    await expect(page.locator("[data-live-agents-band]")).toBeHidden();
    await capture("open");

    for (const key of ["state:input", "state:working", "state:waiting", "state:done"])
      await header(key).click();
    await expect(panel.locator('[data-session-card="status-approval"]')).toBeVisible();
    await expect(panel.locator('[data-session-card="status-working"]')).toBeVisible();
    await expect(panel.locator('[data-session-card="status-wait-commands"]')).toHaveCount(0);
    await expect(panel.locator('[data-session-card="status-done"]')).toHaveCount(0);
    await capture("collapsed");

    await header("state:working").press("Enter");
    await expect(panel.locator('[data-session-card="status-wait-commands"]')).toBeVisible();
    await expect(header("state:working")).toBeFocused();
    for (const density of ["standard", "compact"]) {
      await page.goto(`${fixture.replace("detailed", density)}&global&group=state`);
      await expect(header("state:working")).toBeVisible();
      await capture(`open-${density}`);
    }

    // Without section headers every row names its own state, in the same order.
    await page.goto(`${fixture}&global&group=state`);
    await page.locator("[data-session-view-trigger]").first().click();
    await page.locator('[data-view-option="stateHeaders"]').click();
    await capture("view-menu");
    await page.keyboard.press("Escape");
    await expect(header("state:working")).toHaveCount(0);
    await expect(
      panel.locator('[data-session-card="status-working"] .session-working-label'),
    ).toBeVisible();
    await expect(panel.locator('[data-session-card="status-approval"]')).toContainText(
      "Need approval",
    );
    await page.mouse.move(5, 5);
    await capture("no-headers");
    await page.screenshot({ path: path.join(directory, `${theme}-${width}-no-headers-page.png`) });

    await page.goto(`${fixture}&global&group=date`);
    await expect(
      panel.locator('[data-session-card="status-done"]').getByRole("img", { name: "Done" }),
    ).toBeVisible();
    await capture("date");
    // Groupings combine: Date stays on while Project makes the sections.
    await page.locator("[data-session-view-trigger]").first().click();
    const option = (id: string) => page.locator(`[data-view-option="${id}"]`);
    await option("project").click();
    await expect(option("project")).toHaveAttribute("aria-pressed", "true");
    await expect(option("date")).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: path.join(directory, `${theme}-${width}-groupings-menu.png`) });
    await page.keyboard.press("Escape");
    await expect(panel.locator("[data-global-project-group]").first()).toBeVisible();
    await page.mouse.move(5, 5);
    await capture("project-date");
    await page.goto(`${fixture}&global&group=project,state`);
    await expect(panel.locator("[data-global-project-group]").first()).toBeVisible();
    await capture("project-state");

    await page.goto(fixture);
    await expect(page.locator("[data-live-agents-band]")).toBeVisible();
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`All sessions keeps running rows above ordinary ones, with or without the Working section, in ${theme} at ${width}px`, async ({
    page,
  }) => {
    const directory = path.resolve("temp/verification/all-sessions-order");
    await mkdir(directory, { recursive: true });
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?statuses&with-history&global&group=none&wide-workspace&${theme}`,
    );
    const panel = page.locator("[data-session-list-panel]");
    const working = panel.locator('[data-global-section="working"]');
    const top = async (id: string) =>
      (await panel.locator(`[data-session-card="${id}"]`).boundingBox())!.y;
    const expectOrder = async () => {
      const tops = [];
      for (const id of ["status-approval", "status-done", "status-working", "row-demo"])
        tops.push(await top(id));
      expect(tops).toEqual([...tops].sort((a, b) => a - b));
    };
    const capture = (state: string) =>
      page.screenshot({ path: path.join(directory, `final-${theme}-${width}-${state}.png`) });
    await expect(working).toBeVisible();
    await expectOrder();
    await capture("section");

    await page.locator("[data-session-view-trigger]").first().click();
    const option = page.locator('[data-view-option="workingSection"]');
    await expect(option).toHaveAttribute("aria-pressed", "true");
    await option.click();
    await expect(option).toHaveAttribute("aria-pressed", "false");
    await capture("view-menu");
    await page.keyboard.press("Escape");
    await expect(working).toHaveCount(0);
    await expectOrder();
    await page.mouse.move(5, 5);
    await capture("inline");

    // The choice belongs to the Inbox: a grouping replaces it.
    await page.locator("[data-session-view-trigger]").first().click();
    await page.locator('[data-view-option="project"]').click();
    await expect(option).toHaveCount(0);
  });
}

test("All sessions rows lead with their project unless a project header names it", async ({
  page,
}) => {
  const fixture = "/tests/browser/sessions/session-row-layout.html?project-row";
  const projectLine = (id: string) =>
    page.locator(`[data-session-card="${id}"] [data-session-row-project]`);
  await page.goto(`${fixture}&global&group=none`);
  await expect(projectLine("row-working").getByText("bycoda", { exact: true })).toBeVisible();
  await expect(projectLine("row-no-project")).toHaveText(/^Standalone chats/);
  await expect(projectLine("row-long-project")).toContainText("customer-onboarding-platform");
  // Line 1 holds the time and actions; the branch sits below the title.
  await expect(projectLine("row-long")).toContainText(/59m|1h/);
  await expect(projectLine("row-long").locator("[data-session-row-actions]")).toHaveCount(1);
  const card = page.locator('[data-session-card="row-long"]');
  const header = card.locator("[data-session-row-header]");
  await expect(header.locator("[data-session-row-actions]")).toHaveCount(0);
  const [title, branch] = await Promise.all([
    header.boundingBox(),
    card.locator("[data-session-row-branch]").boundingBox(),
  ]);
  expect(branch!.y).toBeGreaterThan(title!.y);

  await page.goto(`${fixture}&global&group=none&density=detailed`);
  const multi = page.locator('[data-session-card="row-multi"]');
  await expect(multi).not.toContainText("18m 39s");
  await expect(multi.locator("[data-session-row-branch]")).toContainText("main");

  await page.goto(`${fixture}&global&group=none&density=compact`);
  await expect(page.locator("[data-session-row-project]")).toHaveCount(0);
  await expect(
    page.locator('[data-session-card="row-working"] [data-session-project-mark]'),
  ).toHaveCount(1);

  await page.goto(`${fixture}&global&group=project`);
  await expect(page.locator("[data-global-project-group]").first()).toBeVisible();
  await expect(page.locator("[data-session-row-project]")).toHaveCount(0);

  await page.goto(fixture);
  await expect(page.locator('[data-session-card="row-working"]')).toBeVisible();
  await expect(page.locator("[data-session-row-project]")).toHaveCount(0);
});

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`All sessions title error stays inline, dismissible, and aligns branchless rows in ${theme} at ${width}px`, async ({
    page,
  }) => {
    const directory = path.resolve("temp/verification/all-sessions-title-error");
    await mkdir(directory, { recursive: true });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 800 });
    await page.goto(
      `/tests/browser/sessions/session-row-layout.html?project-row&global&group=none&density=detailed&title-error${theme === "light" ? "&light" : ""}`,
    );
    const plainRow = page.locator('[data-session-card="row-no-project"]');
    await expect(plainRow).toBeVisible();
    const plainActivity = plainRow.locator("[data-session-row-activity]");
    const plainTitle = plainRow.locator("[data-session-select]");
    const [activityBox, titleBox] = await Promise.all([
      plainActivity.boundingBox(),
      plainTitle.boundingBox(),
    ]);
    expect(Math.abs(activityBox!.x - titleBox!.x)).toBeLessThanOrEqual(2);
    await plainRow.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Regenerate title", exact: true }).click();
    const alert = plainRow.getByRole("alert");
    await expect(alert).toContainText("Could not regenerate title");
    await expect(alert.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
    await expect(alert.getByRole("button", { name: "Dismiss", exact: true })).toBeVisible();
    expect(
      await plainRow.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    ).toBe(true);
    await page.screenshot({
      path: path.join(directory, `all-sessions-title-error-${theme}-${width}.png`),
    });
    await alert.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(plainRow.getByRole("alert")).toHaveCount(0);
  });
}

test("session drag grouping shows compact drag chip, clean target ring, and folder tree guides", async ({
  page,
}) => {
  const directory = path.resolve("temp/verification/session-drag-grouping");
  await mkdir(directory, { recursive: true });
  page.setDefaultTimeout(5000);
  // A busy machine loads a page slower than it answers an action.
  page.setDefaultNavigationTimeout(30_000);
  for (const theme of ["dark", "light"] as const) {
    for (const width of [1280, 800] as const) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/tests/browser/sessions/session-row-layout.html?virtual-folders&${theme}`);
      const cards = page.locator("[data-session-card]");
      // Drag a pinned session onto another pinned session (both visible below the folders).
      const source = page.locator('[data-session-card="virtual-5"]');
      const target = page.locator('[data-session-card="virtual-6"]');
      await expect(source).toBeVisible();
      await expect(target).toBeVisible();
      const sBox = (await source.boundingBox())!;
      const tBox = (await target.boundingBox())!;
      await page.mouse.move(sBox.x + sBox.width / 2, sBox.y + sBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(tBox.x + tBox.width / 2, tBox.y + tBox.height / 2, { steps: 6 });
      const chip = page.locator(".pointer-drag-chip");
      await expect(chip).toBeVisible();
      await expect(target).toHaveAttribute("data-drop-indicator", "group");
      await expect(target.locator("[data-session-group-cue]")).toBeVisible();
      await page.screenshot({
        path: path.join(directory, `drag-group-${theme}-${width}.png`),
      });
      await page.mouse.up();
      await expect(chip).toHaveCount(0);
      await expect(cards.first()).toBeVisible();
    }
  }
});
