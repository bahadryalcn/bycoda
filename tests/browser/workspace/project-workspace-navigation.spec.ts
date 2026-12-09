import { expect, test, type Locator, type Page } from "@playwright/test";

test("opens a synced Windows workspace from its parent group", async ({ page }, testInfo) => {
  await page.goto(
    "/tests/browser/workspace/project-workspace-navigation.html?layout=1&synced-workspace",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  const rail = page.locator('[data-side-pane="rail"]');
  const workspace = rail.locator('[data-project-group="team"] [data-project-group="wallet"]');
  const open = workspace.getByRole("button", { name: "Open Wallet", exact: true });
  await open.click();
  await expect(page.getByLabel("Selected live session")).toHaveText("remote://windows/G:/wallet");
  await expect(
    workspace.locator('[data-project-path="remote://windows/G:/wallet/mobile"]'),
  ).toBeVisible();
  await expect(rail.locator('[data-project-path="remote://windows/G:/wallet"]')).toHaveCount(0);

  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(open).toBeInViewport();
      await rail.screenshot({ path: testInfo.outputPath(`workspace-${theme}-${width}.png`) });
    }
  }
});

test("workspaces and direct projects line up inside a group", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/workspace/project-workspace-navigation.html?nested-workspaces");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const rail = page.locator('[data-side-pane="rail"]');
  const team = rail.locator('[data-project-group="team"]');
  const project = team.locator('[data-project-path="G:/tools"]');
  const rows = [
    team.locator('[data-project-group="shop"] > [data-group-row]'),
    team.locator('[data-project-group="docs"] > [data-group-row]'),
  ];
  await expect(project).toBeVisible();
  // The text itself is measured: a label's box can start before its first letter.
  const textStart = (row: Locator, name: string) =>
    row.getByText(name, { exact: true }).evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().x;
    });
  const center = async (icon: Locator) => {
    const box = (await icon.boundingBox())!;
    return box.x + box.width / 2;
  };
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const density of ["compact", "comfortable", "touch"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.controlDensity = value;
      }, density);
      for (const width of [56, 176, 260]) {
        await rail.evaluate((element, size) => {
          element.style.width = `${size}px`;
        }, width);
        const projectCenter = await center(project.locator(".project-card-logo"));
        for (const [index, row] of rows.entries()) {
          const icon = row.locator("button").first();
          expect(Math.abs((await center(icon)) - projectCenter)).toBeLessThan(1);
          if (width > 140)
            expect(
              Math.abs(
                (await textStart(row, ["shop", "docs"][index])) -
                  (await textStart(project, "tools")),
              ),
            ).toBeLessThan(1);
        }
      }
      await team.screenshot({ path: testInfo.outputPath(`nested-${theme}-${density}.png`) });
    }
  }
});

test("No project stays beside All sessions when Projects collapses", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/workspace/project-workspace-navigation.html?layout=1");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const rail = page.locator('[data-side-pane="rail"]');
  const row = rail.getByRole("button", { name: "Standalone chats", exact: true });
  const projects = rail.getByRole("button", { name: "Projects", exact: true });
  const allSessions = rail
    .locator("[data-rail-section-header]")
    .filter({ hasText: "All sessions" });
  await expect(row).toBeVisible();
  await expect(allSessions.or(row).or(projects)).toHaveText([
    /All sessions/,
    "Standalone chats",
    "Projects",
  ]);
  await projects.click();
  await expect(projects).toHaveAttribute("aria-expanded", "false");
  await expect(row).toBeVisible();
  await projects.click();
  await row.click();
  await expect(page.getByLabel("Selected live session")).toHaveText("~");
  await expect(row).toHaveAttribute("aria-current", "page");
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(row).toBeInViewport();
      await rail.screenshot({
        path: testInfo.outputPath(`rail-${theme}-${width}.png`),
      });
    }
  }
});

test("empty and collapsed project rail keeps project add actions visible across themes", async ({
  page,
}, testInfo) => {
  await page.goto(
    "/tests/browser/workspace/project-workspace-navigation.html?layout=1&empty-projects=1",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  const rail = page.locator('[data-side-pane="rail"]');
  const headerAdd = rail.getByRole("button", { name: "Open project", exact: true });
  const starter = rail.locator("[data-project-empty-starter]");
  await expect(headerAdd).toBeVisible();
  await expect(headerAdd).toHaveCSS("opacity", "1");
  await expect(starter).toBeVisible();
  await expect(starter).toContainText("No projects yet");

  await starter.locator('[data-split-part="primary"]').click();
  await expect(page.getByLabel("Selected live session")).toHaveText("open-project");

  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(starter).toBeInViewport();
      const starterBox = (await starter.boundingBox())!;
      const menuBox = (await starter.locator('[data-split-part="menu"]').boundingBox())!;
      expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(starterBox.x + starterBox.width + 1);
      await rail.screenshot({
        path: testInfo.outputPath(`empty-rail-${theme}-${width}.png`),
      });
    }
  }

  // Collapse Projects: the split button stays reachable below the collapsed headers.
  const projects = rail.getByRole("button", { name: "Projects", exact: true });
  await projects.click();
  await expect(projects).toHaveAttribute("aria-expanded", "false");
  const collapsedAdd = rail.locator("[data-project-collapsed-add]");
  await expect(collapsedAdd).toBeVisible();
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(collapsedAdd).toBeInViewport();
      await rail.screenshot({
        path: testInfo.outputPath(`collapsed-empty-rail-${theme}-${width}.png`),
      });
    }
  }
});

test("session preview replaces browsing tabs and keeps drafts across themes and narrow layouts", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/browser/workspace/project-workspace-navigation.html?session-preview=1");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const tabs = page.locator("[data-title-tab-id]");
  const discussions = page.locator("aside").getByRole("button", { name: /^Discussion / });
  for (let i = 0; i < 10; i++) await discussions.nth(i).click();
  await expect(tabs).toHaveCount(1);
  await expect(page.getByLabel("Active discussion")).toHaveText("Discussion 10");
  await expect(tabs.locator(".italic")).toHaveCount(1);
  await page.getByLabel("Draft", { exact: true }).fill("Keep this draft");
  // The open discussion shows its own composer, so it is not marked while typing.
  await expect(discussions.nth(9)).not.toHaveAccessibleName(/\bDraft\b/);
  await discussions.nth(0).click();
  // Leaving it marks the discussion that still holds unsent text.
  await expect(discussions.nth(9)).toHaveAccessibleName(/\bDraft\b/);
  await expect(discussions.nth(0)).not.toHaveAccessibleName(/\bDraft\b/);
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await page.locator("aside").screenshot({
      path: testInfo.outputPath(`session-draft-mark-${theme}.png`),
    });
  }
  await page.evaluate(() => document.documentElement.classList.remove("theme-light"));
  await expect(tabs).toHaveCount(2);
  await discussions.nth(1).dblclick();
  await discussions.nth(2).click();
  await expect(tabs).toHaveCount(3);
  await discussions.nth(9).click();
  await expect(page.getByLabel("Draft", { exact: true })).toHaveValue("Keep this draft");
  // Intentional kept tabs should scroll rather than collapse their labels.
  for (let i = 0; i < 8; i++) await discussions.nth(i).dblclick();
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [390, 1000]) {
      await page.setViewportSize({ width, height: 800 });
      await discussions.nth(9).click();
      const activeTab = tabs.filter({
        has: page.locator('button[data-button-selected="true"]'),
      });
      await expect(activeTab).toBeInViewport();
      expect(
        await tabs.first().evaluate((node) => node.getBoundingClientRect().width),
      ).toBeGreaterThanOrEqual(159);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: testInfo.outputPath(`session-preview-${theme}-${width}.png`),
      });
    }
  }
});

test("working sessions and usage meters stay contained in narrow and short workspaces", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language", "en"));
  await page.goto("/tests/browser/workspace/project-workspace-navigation.html?layout=1");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const rail = page.locator('[data-side-pane="rail"]');
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [390, 768, 800, 1280, 1440]) {
      await page.setViewportSize({ width, height: width === 768 ? 560 : 800 });
      await rail.evaluate((element) => {
        element.style.width = "260px";
      });
      const toggle = rail.getByRole("button", { name: /^Activity/ });
      if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
      const firstCard = rail.locator("[data-live-agent-card]").first();
      await expect(firstCard).toBeVisible();
      const ledger = await rail.locator(".bycoda-project-ledger").boundingBox();
      const activity = await rail.locator("[data-live-agents-preview]").boundingBox();
      expect(ledger!.y + ledger!.height).toBeLessThanOrEqual(activity!.y);
      expect(await firstCard.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      const lines = await firstCard.locator(":scope > span").evaluateAll((nodes) =>
        nodes.map((node) => {
          const rect = node.getBoundingClientRect();
          return {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            bottom: rect.bottom,
          };
        }),
      );
      expect(lines).toHaveLength(2);
      expect(lines[1].y).toBeGreaterThanOrEqual(lines[0].bottom);
      expect(Math.abs(lines[0].x - lines[1].x)).toBeLessThan(1);
      await expect(rail.getByRole("button", { name: "Notes", exact: true })).toBeInViewport();
      await expect(
        rail
          .getByRole("navigation", { name: "Account", exact: true })
          .getByRole("button", { name: "Settings", exact: true }),
      ).toBeInViewport();
      const usage = page.locator("[data-provider-usage]");
      const chips = usage.getByRole("button", { name: /usage details/ });
      await expect(chips).toHaveCount(2);
      for (const chip of await chips.all()) {
        const chipName = await chip.getAttribute("aria-label");
        const context = `${chipName}, ${width}px, ${theme} theme`;
        await expect(chip, context).toBeVisible();
        const meters = chip.locator("[data-compact]");
        await expect(meters, context).toHaveCount(2);
        for (const meter of await meters.all()) {
          // Text-wide values fit beside each other down to the narrowest window.
          await expect(meter, context).toBeVisible();
          // A resting quota is text on the canvas: as wide as its value, with no track fill.
          expect((await meter.boundingBox())?.width, context).toBeLessThan(48);
          await expect(meter.getByRole("meter"), context).toHaveCSS(
            "background-color",
            "rgba(0, 0, 0, 0)",
          );
        }
        const contained = await chip.evaluate((node) => {
          const outer = node.getBoundingClientRect();
          return [...node.querySelectorAll("span, [data-compact]")].every((child) => {
            // Hidden descendants and `display: contents` wrappers have no box.
            if (child.getClientRects().length === 0) return true;
            const rect = child.getBoundingClientRect();
            return rect.left >= outer.left - 1 && rect.right <= outer.right + 1;
          });
        });
        expect(contained, context).toBe(true);
      }
      const boxes = await chips.evaluateAll((nodes) =>
        nodes.map((node) => {
          const rect = node.getBoundingClientRect();
          return { left: rect.left, right: rect.right };
        }),
      );
      expect(boxes[1].left).toBeGreaterThanOrEqual(boxes[0].right);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      if (width === 390 || width === 1440)
        await page.screenshot({
          path: testInfo.outputPath(`shell-${width}-${theme}.png`),
        });
      if (width === 800 || width === 1280)
        await rail.screenshot({
          path: testInfo.outputPath(`rail-${width}-${theme}.png`),
        });
    }
  }
  const firstCard = rail.locator("[data-live-agent-card]").first();
  await expect(rail.locator("[data-live-agent-card]")).toHaveCount(8);
  await expect(rail.locator('[data-live-agent-state="done"]')).toHaveCount(2);
  // The expanded list must scroll, never squeeze record rows until their text overlaps.
  for (const height of [560, 800]) {
    await page.setViewportSize({ width: 390, height });
    await rail.evaluate((element) => {
      element.style.width = "260px";
    });
    const geometry = await rail.locator("[data-live-agent-card]").evaluateAll((nodes) =>
      nodes.map((node) => {
        const row = node.getBoundingClientRect();
        const title = node.querySelector("[data-live-agent-title]")!.getBoundingClientRect();
        const details = node.querySelector("[data-live-agent-details]")!.getBoundingClientRect();
        return {
          top: row.top,
          bottom: row.bottom,
          titleBottom: title.bottom,
          detailsTop: details.top,
          detailsBottom: details.bottom,
        };
      }),
    );
    geometry.forEach((row, index) => {
      expect(row.detailsTop).toBeGreaterThanOrEqual(row.titleBottom);
      expect(row.detailsBottom).toBeLessThanOrEqual(row.bottom);
      if (index > 0) expect(row.top).toBeGreaterThanOrEqual(geometry[index - 1].bottom);
    });
    const last = rail.locator("[data-live-agent-card]").last();
    await last.focus();
    await expect(last).toBeInViewport();
    await page.screenshot({
      path: testInfo.outputPath(`working-expanded-${height}.png`),
    });
  }
  await firstCard.focus();
  await firstCard.press("Enter");
  await expect(page.getByLabel("Selected live session")).toHaveText("live-0");
  const activity = rail.getByRole("region", { name: "Activity", exact: true });
  const activityToggle = activity.getByRole("button", { name: /^Activity/ });
  await expect(activityToggle).toHaveAttribute("aria-expanded", "true");
  await expect(activity.getByLabel("Needs input: 1", { exact: true })).toHaveText("1");
  await activityToggle.click();
  await expect(activityToggle).toHaveAttribute("aria-expanded", "false");
  await expect(activity.getByLabel("Needs input: 1", { exact: true })).toHaveText("1");
  await expect(firstCard).toBeHidden();
  await activityToggle.click();
  await expect(activityToggle).toHaveAttribute("aria-expanded", "true");
  await expect(firstCard).toBeVisible();
  const details = page.getByRole("button", {
    name: "Codex usage details",
    exact: true,
  });
  await details.focus();
  await details.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details).toBeFocused();
  await rail.evaluate((element) => {
    element.style.width = "130px";
  });
  const compactActivity = rail.getByRole("button", { name: "Activity", exact: true });
  await expect(compactActivity).toHaveAttribute("aria-expanded", "false");
  await compactActivity.press("Enter");
  await expect(compactActivity).toHaveAttribute("aria-expanded", "true");
  await expect(
    rail.getByRole("button", { name: /Improve the shared interface/ }).first(),
  ).toBeVisible();
});

test("Claude usage meters show saved data and leave every reset action visible", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language", "en"));
  await page.setViewportSize({ width: 800, height: 800 });
  await page.goto(
    "/tests/browser/workspace/project-workspace-navigation.html?layout=1&usage-resets=1",
  );
  await page.getByRole("button", { name: "Claude Code usage details", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "Claude Code usage details", exact: true });
  await expect(dialog.getByRole("button", { name: "Personal", pressed: true })).toBeVisible();
  await expect(dialog.getByText(/^Refresh failed\. Updated \d+m ago$/)).toBeVisible();
  await expect(dialog.locator("[data-quota-reset-icon]")).toHaveCSS(
    "mask-image",
    /quota-reset\.png/,
  );
  await expect(await page.request.get("/quota-reset.png")).toBeOK();

  const resets = dialog.getByRole("list", { name: "Available banked resets" });
  const buttons = resets.getByRole("button", { name: "Use reset", exact: true });
  await expect(resets.getByRole("heading", { level: 4 })).toHaveCount(4);
  await expect(buttons).toHaveCount(4);
  for (const button of await buttons.all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect(button).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  }
  await buttons.last().focus();
  await page.keyboard.press("Enter");
  await expect(resets.getByRole("button", { name: "Confirm", exact: true })).toBeInViewport();
  await resets.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(buttons).toHaveCount(4);
});

test("usage meters share a solid popover and show reset actions only with credits", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 800, height: 800 });
  await page.goto(
    "/tests/browser/workspace/project-workspace-navigation.html?layout=1&usage-resets=1",
  );
  for (const [provider, resetCount] of [
    ["Codex", 2],
    ["OpenCode", 0],
    ["Grok Build", 0],
    ["Pi · OpenAI Codex", 0],
  ] as const) {
    if (provider.startsWith("Pi")) {
      await page.goto(
        "/tests/browser/workspace/project-workspace-navigation.html?layout=1&pi-usage=1",
      );
    }
    const name = provider + " usage details";
    await page.getByRole("button", { name, exact: true }).click();
    const dialog = page.getByRole("dialog", { name, exact: true });
    await expect(dialog.locator("..").locator(".popover-solid")).toHaveCount(1);
    await expect(dialog.getByRole("meter").first()).toBeVisible();
    const icon = dialog.locator("[data-quota-reset-icon]");
    if (resetCount > 0) await expect(icon).toHaveCSS("mask-image", /quota-reset\.png/);
    else await expect(icon).toHaveCount(0);
    const actions = dialog.getByRole("button", { name: "Use reset", exact: true });
    await expect(actions).toHaveCount(resetCount);
    for (const action of await actions.all()) await expect(action).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
});

test("Inbox keeps long issue titles readable and list actions available", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/browser/workspace/project-workspace-navigation.html?inbox-layout=1");
  const card = page.getByRole("button", { name: /DESIGN-1:/ }).first();
  await expect(card).toBeVisible();
  const divider = page.getByRole("separator", {
    name: "Resize inbox list",
    exact: true,
  });
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await card.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      const title = card.getByText(/^Preserve readable shared interface/);
      // A row is one compact line: the long title is cut with an ellipsis inside the card
      // (the hover card carries the full title) and never wraps or widens it.
      expect(await title.evaluate((node) => node.getBoundingClientRect().height)).toBeLessThan(25);
      if (width === 390)
        expect(await title.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      if (width === 1440)
        await page.screenshot({
          path: testInfo.outputPath(`inbox-${theme}.png`),
        });
    }
  }
  await expect(divider).toHaveAttribute("aria-valuenow", "320");
  await divider.focus();
  await divider.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "330");
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(divider).toHaveAttribute("aria-valuenow", "195");
  await page.setViewportSize({ width: 1440, height: 800 });
  await expect(divider).toHaveAttribute("aria-valuenow", "330");
  const search = page.getByRole("textbox", {
    name: "Filter loaded items",
    exact: true,
  });
  await search.fill("layouts 12");
  await expect(page.getByRole("button", { name: /DESIGN-12:/ })).toBeVisible();
  await expect(card).toBeHidden();
  await search.fill("");
  await card.focus();
  await card.press("Enter");
  await expect(card).toHaveAttribute("aria-current", "true");
});

test("Inbox refresh keeps focus and shows progress only on the initiating action", async ({
  page,
}) => {
  await page.goto("/tests/browser/workspace/project-workspace-navigation.html?inbox-layout=1");
  await expect(page.getByRole("button", { name: /DESIGN-1:/ }).first()).toBeVisible();
  await page.evaluate(() => {
    (window as any).inboxRefreshControl.hold = true;
  });
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  await refresh.focus();
  await refresh.press("Enter");
  await expect(refresh).toHaveAttribute("aria-busy", "true");
  await expect(refresh).toBeFocused();
  await page.keyboard.press("Enter");
  expect(await page.evaluate(() => (window as any).inboxRefreshControl.calls)).toBe(1);
  await page.evaluate(() => (window as any).inboxRefreshControl.release());
  await expect(refresh).not.toHaveAttribute("aria-busy", "true");
  await expect(page.getByRole("button", { name: /DESIGN-1:/ }).first()).toBeVisible();
});

test("Inbox review separates unread, draft, review and pending checks and restores filtered work", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/workspace/project-workspace-navigation.html?inbox-review=1");
  const first = page.getByRole("button", { name: /checks 1, / });
  const draft = page.getByRole("button", { name: /checks 2, / });
  await expect(first.locator("[data-inbox-unread]")).toHaveCount(1);
  await first.click();
  await expect(first.locator("[data-inbox-unread]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Merge pull request", exact: true })).toBeVisible();
  await draft.click();
  await expect(page.getByRole("button", { name: "Ready for review", exact: true })).toBeVisible();
  await expect(draft.locator("[data-inbox-unread]")).toHaveCount(0);
  await first.click();
  // Checks live in Summary; the tab row's checks pill reveals them.
  await page.locator("[data-pr-checks-pill]").click();
  const failure = page.locator("summary").filter({
    has: page.getByText(
      "Browser regression checks for keyboard focus and long pull request titles",
      { exact: true },
    ),
  });
  const failureDetails = failure.locator("..");
  await failure.focus();
  if ((await failureDetails.getAttribute("open")) !== null) await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(failureDetails).toHaveJSProperty("open", true);
  await expect(
    page.getByRole("paragraph").filter({
      hasText:
        "The focused control must remain visible after returning to the filtered pull request list.",
    }),
  ).toBeVisible();
  await expect(page.getByText("In progress", { exact: true }).first()).toBeVisible();
  for (const width of [768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const heading = page.getByRole("heading", {
      name: /Review the shared interface keyboard/,
    });
    expect(await heading.evaluate((node) => node.scrollHeight <= node.clientHeight + 1)).toBe(true);
    expect(
      await page
        .locator("[data-check-name]")
        .first()
        .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
    ).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await page.screenshot({
    path: testInfo.outputPath("inbox-review-checks.png"),
  });
  // Rows are compact, so a short window keeps the filtered list taller than its viewport.
  await page.setViewportSize({ width: 1440, height: 400 });
  const search = page.getByRole("textbox", {
    name: "Filter loaded items",
    exact: true,
  });
  await search.fill("checks 1");
  const selected = page.getByRole("button", { name: /checks 12, / });
  await selected.click();
  // The Inbox list is a shared ContinuousList; its root is the scroll viewport.
  const scroller = page.locator('[data-continuous-list^="inbox:"]');
  await scroller.evaluate((node) => {
    node.scrollTop = 200;
  });
  const scroll = await scroller.evaluate((node) => node.scrollTop);
  expect(scroll).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Leave Inbox", exact: true }).click();
  await expect(selected).toHaveCount(0);
  await page.getByRole("button", { name: "Return to Inbox", exact: true }).click();
  await expect(search).toHaveValue("checks 1");
  await expect(selected).toHaveAttribute("aria-current", "true");
  await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBe(scroll);
  const calls = await page.evaluate(() => (window as any).inboxReviewCalls as string[]);
  expect(calls.filter((command) => /comment|pr_action|review_submit|merge/.test(command))).toEqual(
    [],
  );
});

test("compact rail centers group and social icons without wrapping labels", async ({
  page,
}, testInfo) => {
  await page.evaluate(() => {
    localStorage.setItem("bycoda.experimental.social.v1", "true");
    window.dispatchEvent(new Event("bycoda:experimental-social-change"));
  });
  const rail = page.locator('[data-side-pane="rail"]');
  const social = rail.getByRole("button", {
    name: "Social Media",
    exact: true,
  });
  const label = social.getByText("Social Media", { exact: true }).first();
  const groupHeader = page.locator('[data-project-group="team"] > .project-reorder-item');
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [56, 80, 139, 176, 260]) {
      await rail.evaluate((element, size) => {
        element.style.width = `${size}px`;
      }, width);
      if (width > 200) await social.focus();
      // This is the compact rail owner; resizing its box does not switch its mode.
      await expect(label).toHaveCount(0);
      // A rail too narrow for every tool keeps the rest behind its More tools button.
      if (width < 100) {
        await expect(social).toHaveCount(0);
        await expect(rail.getByRole("button", { name: "More tools", exact: true })).toBeVisible();
        continue;
      }
      await expect(social).toHaveAccessibleName("Social Media");
      if (width < 140) {
        for (const [container, icon] of [
          [social, social.locator("svg")],
          [groupHeader, groupHeader.locator("button").first().locator("svg").first()],
        ]) {
          const outer = await container.boundingBox();
          const inner = await icon.boundingBox();
          expect(outer).not.toBeNull();
          expect(inner).not.toBeNull();
          expect(Math.abs(inner!.x + inner!.width / 2 - outer!.x - outer!.width / 2)).toBeLessThan(
            2,
          );
        }
      }
      const targetHeight = await social.evaluate((element) => {
        const probe = document.createElement("span");
        probe.style.blockSize = "var(--ui-control-height-compact)";
        probe.style.position = "absolute";
        element.append(probe);
        const height = probe.getBoundingClientRect().height;
        probe.remove();
        return height;
      });
      expect((await social.boundingBox())!.height).toBeCloseTo(targetHeight, 1);
    }
  }
  await rail.evaluate((element) => {
    element.style.width = "139px";
  });
  await rail.screenshot({ path: testInfo.outputPath("compact-rail.png") });
  await social.focus();
  await expect(social).toBeFocused();
  await page.evaluate(() => {
    window.addEventListener(
      "bycoda:open-social-panel",
      (event) => {
        document.body.dataset.socialCwd = (event as CustomEvent).detail.cwd;
      },
      { once: true },
    );
  });
  await social.press("Enter");
  await expect(page.locator("body")).toHaveAttribute("data-social-cwd", "G:/wallet/api");
});

test("rail appearance keeps compact five-column icons and applies independent translucent colors", async ({
  page,
}, testInfo) => {
  await page
    .locator('[data-project-group="wallet"] > .project-reorder-item')
    .click({ button: "right" });
  // Appearance controls live in the menu's Appearance popover, not inline.
  await page
    .getByRole("menu", { name: "Project group actions", exact: true })
    .getByRole("menuitem", { name: "Appearance", exact: true })
    .click();
  const menu = page.getByRole("dialog", { name: "Appearance", exact: true });
  await expect(menu.getByRole("radiogroup", { name: "Project icons", exact: true })).toHaveCount(0);
  const iconPreview = menu.locator("[data-project-icon-preview] svg[data-project-monogram]");
  await expect(iconPreview).toBeVisible();
  const iconHeading = await menu.getByText("Project icon", { exact: true }).boundingBox();
  expect(iconHeading!.width).toBeGreaterThan(50);
  await menu.getByLabel("Color 7", { exact: true }).click();
  await expect(iconPreview).toHaveAttribute("data-project-color", /.+/);
  await menu.getByText("Background colors", { exact: true }).click();
  await menu.getByRole("checkbox", { name: "Group header", exact: true }).check();
  const visibility = menu.getByRole("slider").first();
  await visibility.press("Home");
  for (let index = 0; index < 3; index++) await visibility.press("PageUp");
  for (let index = 0; index < 5; index++) await visibility.press("ArrowRight");
  await menu.getByRole("checkbox", { name: "Expanded contents", exact: true }).check();
  await menu.getByRole("button", { name: "Expanded contents: Color", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Expanded contents: Color", exact: true });
  // Using the nested colour picker keeps the group menu open.
  await picker.getByRole("slider", { name: "Hue", exact: true }).click();
  await picker.getByRole("textbox", { name: "Hex color", exact: true }).fill("#22c55e");
  await expect(
    page.getByRole("menu", { name: "Project group actions", exact: true }),
  ).toBeVisible();
  // Clicking elsewhere in the appearance popover closes only the colour picker.
  await menu.getByText("Project icon", { exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect(menu).toBeVisible();
  const group = page.locator('[data-project-group="wallet"]');
  await expect(group.locator(":scope > .project-reorder-item")).toHaveAttribute("style", /35%/);
  await expect(group.locator(":scope > .project-reorder-item")).toHaveCSS("opacity", "1");
  expect(
    await group
      .locator(":scope > .project-reorder-item")
      .evaluate((node) => getComputedStyle(node).backgroundColor),
  ).not.toBe(
    await group
      .locator("[data-project-group-items]")
      .evaluate((node) => getComputedStyle(node).backgroundColor),
  );
  await page.screenshot({ path: testInfo.outputPath("rail-colors.png") });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "Project group actions", exact: true })).toHaveCount(
    0,
  );
  await page.locator('[data-project-path="G:/wallet/api"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Appearance", exact: true }).click();
  await page.getByText("Background colors", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Project row", exact: true }).check();
  expect(
    await page
      .locator('[data-project-path="G:/wallet/api"]')
      .evaluate((node) => getComputedStyle(node).backgroundColor),
  ).not.toBe("rgba(0, 0, 0, 0)");
});

test("project menu offers a separate disk folder rename", async ({ page }) => {
  await page.locator('[data-project-path="G:/wallet/api"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename folder…", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "Rename folder",
    exact: true,
  });
  await dialog.getByRole("textbox", { name: "Folder name", exact: true }).fill("payment-api");
  await dialog.getByRole("button", { name: "Rename folder", exact: true }).click();
  await expect(page.getByLabel("Renamed folder")).toHaveText("G:/wallet/api:payment-api");
  await expect(dialog).toHaveCount(0);
});

test.beforeEach(async ({ page }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("bycoda.language", "en");
    const inboxRefreshControl = { hold: false, calls: 0, release: () => {} };
    Object.assign(window, {
      inboxRefreshControl,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        metadata: {
          currentWebview: { label: "fixture" },
          currentWindow: { label: "fixture" },
        },
        transformCallback: () => 1,
        invoke: async (command: string, args: Record<string, unknown> = {}) => {
          if (command === "fetch_pi_usage") {
            return {
              status: "ok",
              windows: {
                session: { usedPercent: 24, windowMinutes: 300, resetsAt: Date.now() + 3_600_000 },
                weekly: {
                  usedPercent: 39,
                  windowMinutes: 10080,
                  resetsAt: Date.now() + 86_400_000,
                },
              },
            };
          }
          const cwd = String(args.cwd ?? "G:/wallet/api");
          if (new URL(location.href).searchParams.has("inbox-review")) {
            const calls = ((window as any).inboxReviewCalls ??= []) as string[];
            calls.push(command);
            const title =
              "Review the shared interface keyboard navigation and preserve every long pull request title while repairing failed browser checks";
            const item = (number: number) => ({
              kind: "pr",
              number,
              title: `${title} ${number}`,
              repo: "fixture/repository",
              url: `https://github.com/fixture/repository/pull/${number}`,
              state: "open",
              draft: number === 2,
              updatedAt: new Date(Date.now() - number * 1000).toISOString(),
              labels: [],
              assignees: [],
            });
            if (command.endsWith("_status"))
              return {
                connected: command === "git_github_status",
                login: "fixture",
              };
            if (command === "git_github_repositories") return ["fixture/repository"];
            if (command === "git_github_work_items")
              return Array.from({ length: 40 }, (_, index) => item(index + 1));
            if (command === "git_github_work_item") return item(Number(args.number));
            // Pull request detail, discussion, diff and checks come from this computer's Host.
            const localHost = {
              id: "fixture-local-host",
              name: "This computer (local sync)",
              localHost: true,
              environmentId: "fixture-local-host",
              endpoint: "http://127.0.0.1:1",
            };
            if (command === "local_host_connect") return localHost;
            if (command === "remote_machines") return [localHost];
            if (command === "remote_request") {
              calls.push(String(args.method));
              const params = (args.params ?? {}) as { cwd?: string };
              switch (args.method) {
                case "environment.describe":
                  return {
                    environmentId: localHost.environmentId,
                    capabilities: ["pullRequests.service.v1"],
                  };
                case "projects.list":
                  return [];
                case "projects.open":
                  return { id: "fixture-project", cwd: params.cwd, name: "api" };
                case "pullRequests.detail": {
                  const ref = (args.params as { ref: { repo: string; number: number } }).ref;
                  return {
                    ref: { host: "github.com", repo: ref.repo, number: ref.number },
                    url: `https://github.com/${ref.repo}/pull/${ref.number}`,
                    title: `${title} ${ref.number}`,
                    state: "open",
                    isDraft: ref.number === 2,
                    headSha: "a".repeat(40),
                    body: "Offline review fixture. No remote writes are allowed.",
                    author: { login: "fixture" },
                    baseBranch: "main",
                    headBranch: "review-ui",
                    updatedAt: new Date().toISOString(),
                    createdAt: new Date().toISOString(),
                    additions: 0,
                    deletions: 0,
                    changedFiles: 0,
                    reviewDecision: "review-required",
                    mergeability: "mergeable",
                    mergeState: "blocked",
                    checks: {
                      state: "failing",
                      total: 2,
                      running: 1,
                      passed: 0,
                      failed: 1,
                      awaitingApproval: 0,
                      requiredTotal: 1,
                      failing: [
                        "Browser regression checks for keyboard focus and long pull request titles",
                      ],
                    },
                    observedAt: Date.now(),
                    labels: [],
                    reviewers: [],
                    mergeMethods: ["merge", "squash", "rebase"],
                    autoMergeAllowed: false,
                    viewer: {
                      login: "fixture",
                      canMerge: false,
                      canUpdate: false,
                      didAuthor: false,
                      canUpdateBranch: false,
                    },
                    capabilities: {
                      comment: false,
                      review: false,
                      merge: false,
                      autoMerge: false,
                      draft: false,
                      close: false,
                      updateBranch: false,
                      reviewers: false,
                      labels: false,
                      reactions: false,
                      resolveThreads: false,
                      filesViewed: false,
                      rerunChecks: false,
                      checkLogs: true,
                      approveWorkflows: false,
                    },
                    checkRuns: [
                      {
                        id: "check-1",
                        name: "Browser regression checks for keyboard focus and long pull request titles",
                        workflow: "UI verification",
                        required: true,
                        status: "failure",
                        url: "https://github.com/fixture/repository/actions/runs/1/job/2",
                        jobId: 2,
                      },
                      {
                        id: "check-2",
                        name: "Pending integration checks",
                        workflow: "UI verification",
                        required: false,
                        status: "running",
                      },
                    ],
                  };
                }
                case "pullRequests.activity":
                  return {
                    comments: [],
                    reviewThreads: [],
                    commits: [],
                    commentCount: 0,
                    truncated: false,
                  };
                case "pullRequests.diff":
                  return {
                    headSha: "a".repeat(40),
                    baseSha: "b".repeat(40),
                    patch: "",
                    files: [],
                    truncated: false,
                  };
                case "pullRequests.checkLog":
                  return {
                    log: "",
                    truncated: false,
                    steps: [],
                    annotations: [
                      {
                        path: "src/interface.tsx",
                        line: 12,
                        level: "failure",
                        message:
                          "The focused control must remain visible after returning to the filtered pull request list.",
                      },
                    ],
                  };
              }
              throw new Error(`Unexpected fixture Host operation: ${String(args.method)}`);
            }
            if (/comment|pr_action|review_submit|merge/.test(command))
              throw new Error("Read-only review fixture rejected a write");
          }
          if (new URL(location.href).searchParams.has("inbox-layout")) {
            if (command.endsWith("_status"))
              return { connected: command === "jira_status", login: "fixture" };
            if (command === "jira_list_issues" || command === "jira_list_issue_page") {
              if (inboxRefreshControl.hold) {
                inboxRefreshControl.calls += 1;
                await new Promise<void>((resolve) => {
                  inboxRefreshControl.release = resolve;
                });
              }
              const issues = Array.from({ length: 12 }, (_, index) => ({
                provider: "jira",
                kind: "jira",
                id: `fixture-${index}`,
                identifier: `DESIGN-${index + 1}`,
                number: index + 1,
                title: `Preserve readable shared interface controls and long issue titles across narrow layouts ${index + 1}`,
                url: `https://example.test/browse/DESIGN-${index + 1}`,
                state: "Open",
                stateType: "new",
                updatedAt: new Date().toISOString(),
                labels: [],
                assignees: [],
                draft: false,
                repo: "Design workspace",
                teamId: "design",
                teamName: "Design workspace",
                projectPath: "G:/wallet/api",
              }));
              return command === "jira_list_issue_page" ? { issues, nextPageToken: null } : issues;
            }
            if (command === "jira_issue_details")
              return { body: "Fixture issue description", author: "Fixture" };
            if (command === "jira_issue_thread")
              return {
                comments: [],
                truncated: false,
                reviewDecision: "",
                baseRefName: "",
                headRefName: "",
              };
            if (command === "jira_list_projects") return [];
          }
          const mobile = cwd.endsWith("mobile");
          const worktreesDemo = new URL(window.location.href).searchParams.has("worktrees");
          const branch = worktreesDemo
            ? cwd.includes("wallet-worktrees")
              ? "mc/task"
              : "main"
            : mobile
              ? "feature/mobile"
              : "demo";
          if (command === "git_worktrees" && worktreesDemo)
            return {
              defaultRoot: "G:/wallet-worktrees",
              worktrees: [
                { path: "G:/wallet/api", branch: "main", isMain: true },
                {
                  path: "G:/wallet-worktrees/task",
                  branch: "mc/task",
                  isMain: false,
                },
              ].map((tree) => ({
                ...tree,
                head: "abc123",
                locked: false,
                prunable: false,
                missing: false,
                dirty: true,
                unpushed: 0,
                sessionIds: [],
              })),
            };
          const file = {
            path: `${cwd}/same.ts`,
            relative: "same.ts",
            status: "modified",
            additions: 1,
            deletions: 0,
            staged: false,
            unstaged: true,
          };
          if (command === "git_diff_index" || command === "git_diff_files")
            return {
              repository: true,
              branch,
              head: "abc123",
              files: mobile ? [] : [file],
              conflicts: [],
              operation: mobile ? "rebase" : null,
              additions: 1,
              deletions: 0,
              ahead: 0,
              behind: 0,
              aheadOfDefault: 0,
              headPushed: true,
              remote: null,
              upstream: null,
              defaultBranch: "main",
            };
          if (command === "git_branches")
            return {
              current: branch,
              detached: false,
              branches: [
                { name: branch, current: true, remote: null },
                { name: "main", current: false, remote: null },
              ],
            };
          if (command === "git_history") return { head: "abc123", commits: [] };
          if (command === "git_diff_stats") return { files: 1, additions: 1, deletions: 0 };
          if (command === "git_operation_status")
            return { operation: mobile ? "rebase" : null, conflicts: [] };
          if (command === "git_head_message") return "PFDEV-666 - fix console log move logger";
          if (
            command === "git_remotes" ||
            command === "git_stash_list" ||
            command === "git_tags" ||
            command === "git_submodules"
          )
            return [];
          return null;
        },
      },
    });
  });
  await page.goto("/tests/browser/workspace/project-workspace-navigation.html", {
    waitUntil: "domcontentloaded",
  });
});

async function choose(panel: Locator, label: string, option: string | RegExp) {
  const scope =
    label === "Repository"
      ? panel.getByRole("button", { name: "Repository", exact: true }).locator("..")
      : panel;
  await scope.getByRole("button", { name: new RegExp(`^${label}:`) }).click();
  await panel
    .page()
    .getByRole(
      "option",
      typeof option === "string" ? { name: option, exact: true } : { name: option },
    )
    .click();
}

// The sidebar header is the only worktree selector: "All repositories" first, then every worktree.
async function chooseHeaderWorktree(page: Page, option: string) {
  await page.getByRole("button", { name: "Switch worktree", exact: true }).click();
  const list = page.getByRole("dialog", { name: "Worktrees", exact: true });
  await (
    option === "All repositories"
      ? // The option also carries the total change count.
        list.getByRole("option", { name: /^All repositories\b/ })
      : list.getByRole("option").filter({ hasText: option })
  )
    .first()
    .click();
}

test("main and worktrees remain separate and usable in narrow and wide Changes panels", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/browser/workspace/project-workspace-navigation.html?worktrees=1");
  const panel = page.locator('[data-workspace-source-control="G:/wallet/api"]');
  await expect(panel).toBeVisible();
  // The default scope is All repositories: every worktree with uncommitted changes is a
  // same-level section, the session's worktree first, and each one with changes open.
  await expect(page.getByRole("button", { name: "Switch worktree", exact: true })).toContainText(
    "All repositories",
  );
  const overview = panel.locator("[data-checkout-overview]");
  await expect(overview.locator("[data-git-repository]")).toHaveCount(2);
  const main = overview.locator('[data-git-repository="G:/wallet/api"]');
  await expect(main).toBeVisible();
  await expect(main.locator("header button[aria-expanded]").first()).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  const task = overview.locator('[data-git-repository="G:/wallet-worktrees/task"]');
  const taskToggle = task.locator("header button[aria-expanded]").first();
  // Worktrees with uncommitted changes open by default; only clean ones stay collapsed.
  await expect(taskToggle).toHaveAttribute("aria-expanded", "true");
  await expect(task.getByText("same.ts", { exact: true })).toBeVisible();
  for (const width of [390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .poll(() => panel.evaluate((node) => node.scrollWidth <= node.clientWidth))
      .toBe(true);
  }
  await taskToggle.focus();
  await page.keyboard.press("Enter");
  await expect(taskToggle).toHaveAttribute("aria-expanded", "false");
  await expect(task.getByText("same.ts", { exact: true })).not.toBeVisible();
  await page.keyboard.press("Enter");
  await expect(taskToggle).toHaveAttribute("aria-expanded", "true");
  await task.getByText("same.ts", { exact: true }).click();
  await expect(page.getByRole("status", { name: "Selected review" })).toHaveText(
    "diff:G:/wallet-worktrees/task:G:/wallet-worktrees/task/same.ts",
  );
  // Focusing the worktree in the header leaves one panel with its own branch picker.
  // Header options name a worktree by its branch.
  await chooseHeaderWorktree(page, "mc/task");
  await expect(overview).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Branch mc/task", exact: true })).toBeVisible();
  await chooseHeaderWorktree(page, "All repositories");
  await expect(overview.locator("[data-git-repository]")).toHaveCount(2);
  await expect(taskToggle).toHaveAttribute("aria-expanded", "true");
  await expect(task.getByText("same.ts", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.screenshot({
    path: testInfo.outputPath("source-control-worktrees.png"),
  });
});

test("workspace Git stays in the main panel with compact repo rows and an expanded rebase", async ({
  page,
}, testInfo) => {
  await page.getByRole("button", { name: "Open wallet", exact: true }).click();
  const panel = page.locator('[data-workspace-source-control="G:/wallet"]');
  await expect(panel).toBeVisible();
  await expect(panel.locator("[data-git-repository]")).toHaveCount(2);
  const api = panel.locator('[data-git-repository="G:/wallet/api"]');
  const mobile = panel.locator('[data-git-repository="G:/wallet/mobile"]');
  await expect(api.locator("header button[aria-expanded]").first()).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(mobile.locator("header button[aria-expanded]").first()).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(mobile.getByRole("button", { name: "Continue", exact: true })).toBeVisible();
  await expect(api.getByRole("textbox")).not.toBeVisible();
  await api.locator("header button[aria-expanded]").first().click();
  await expect(api.getByRole("textbox")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("workspace-git-main-panel.png"),
  });
  await panel.evaluate((element) => {
    element.parentElement!.style.width = "320px";
  });
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await panel.evaluate((element) => {
    element.parentElement!.style.width = "520px";
  });
  await api.getByRole("button", { name: "same.ts", exact: true }).first().click();
  await expect(page.getByRole("status", { name: "Selected review" })).toHaveText(
    "diff:G:/wallet/api:G:/wallet/api/same.ts",
  );
  // Repository options name the repository and show its path beneath.
  await choose(panel, "Repository", /^mobile/);
  await expect(panel.locator("[data-git-repository]")).toHaveCount(0);
  await expect(mobile).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Continue", exact: true })).toBeVisible();
  await expect(page.getByRole("status", { name: "Selected project" })).toHaveText("G:/wallet");
});

test("workspace name opens its root without a modal, keeps one root entry and preserves child navigation", async ({
  page,
}, testInfo) => {
  const workspace = page.getByRole("button", {
    name: "Open wallet",
    exact: true,
  });
  await workspace.click();
  await expect(page.getByRole("status", { name: "Selected project" })).toHaveText("G:/wallet");
  await expect(workspace).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator('[data-project-path="G:/wallet"]')).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("workspace-root-selected.png"),
  });
  await page.locator('[data-project-path="G:/wallet/mobile"] button').first().click();
  await expect(page.getByRole("status", { name: "Selected project" })).toHaveText(
    "G:/wallet/mobile",
  );
});

test("ordinary group names are passive and the workspace arrow changes only expansion", async ({
  page,
}) => {
  const group = page.locator('[data-project-group="team"]');
  const name = group.getByText("Team", { exact: true });
  await expect(name).toBeVisible();
  expect(await name.evaluate((element) => element.closest("button") === null)).toBe(true);
  await name.click();
  await expect(page.getByRole("status", { name: "Selected project" })).toHaveText("G:/wallet/api");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const arrow = page.getByRole("button", {
    name: "wallet, 2 projects",
    exact: true,
  });
  await arrow.click();
  await expect(arrow).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Open wallet", exact: true }).click();
  await expect(page.getByRole("status", { name: "Selected project" })).toHaveText("G:/wallet");
  await expect(arrow).toHaveAttribute("aria-expanded", "false");
});

/** Resolve a CSS length expression (for example `var(--ui-control-height-compact)`) to px. */
async function resolvePx(page: Page, expression: string) {
  return page.evaluate((value) => {
    const probe = document.createElement("div");
    probe.style.cssText = `position:absolute;visibility:hidden;height:${value}`;
    document.body.append(probe);
    const px = probe.getBoundingClientRect().height;
    probe.remove();
    return px;
  }, expression);
}

test("rail headers, rows, title bar and session rows grow with the control density", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const expectedMinimum = { compact: 28, comfortable: 32, touch: 44 } as const;
  const clipped = (locator: Locator) =>
    locator.evaluateAll((nodes) =>
      nodes
        .filter((node) => {
          const text = node.querySelector("span.truncate, [class*='truncate']") ?? node;
          const box = node.getBoundingClientRect();
          const textBox = text.getBoundingClientRect();
          return textBox.height > box.height + 0.5 || node.scrollHeight > box.height + 1;
        })
        .map((node) => node.textContent?.trim().slice(0, 40)),
    );
  const setDensity = (density: string) =>
    page.evaluate((value) => {
      document.documentElement.dataset.controlDensity = value;
    }, density);
  const measure = async (locator: Locator, minimum: number, label: string) => {
    const heights = await locator.evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().height),
    );
    expect(heights.length, `${label} must exist`).toBeGreaterThan(0);
    for (const height of heights)
      expect(height, `${label} height ${height}px < ${minimum}px`).toBeGreaterThanOrEqual(
        minimum - 0.5,
      );
    return heights;
  };

  await page.goto("/tests/browser/workspace/project-workspace-navigation.html?layout=1");
  await page.setViewportSize({ width: 1280, height: 900 });
  const rail = page.locator('[data-side-pane="rail"]');
  await rail.evaluate((element) => {
    element.style.width = "260px";
  });
  await rail.getByRole("button", { name: /^Activity/ }).click();
  await expect(rail.locator("[data-live-agent-card]").first()).toBeVisible();
  const headers = rail.locator("[data-rail-section-actions]").locator("..");
  const rows = rail.locator(".project-reorder-item");
  const previous: Record<string, number> = {};
  for (const density of ["compact", "comfortable", "touch"] as const) {
    await setDensity(density);
    const compact = await resolvePx(page, "var(--ui-control-height-compact)");
    expect(compact).toBeGreaterThanOrEqual(expectedMinimum[density]);
    const headerHeights = await measure(headers, compact, `${density} rail section header`);
    const rowHeights = await measure(rows, compact, `${density} rail project row`);
    expect(await clipped(headers), `${density} rail headers clip text`).toEqual([]);
    expect(await clipped(rows), `${density} rail rows clip text`).toEqual([]);
    const header = Math.min(...headerHeights);
    const row = Math.min(...rowHeights);
    if (previous.header !== undefined) {
      expect(header).toBeGreaterThanOrEqual(previous.header);
      expect(row).toBeGreaterThanOrEqual(previous.row);
    }
    previous.header = header;
    previous.row = row;
    // Rows must not overlap vertically in the ledger.
    const boxes = await rows.evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, visible: box.height > 0 };
      }),
    );
    const sorted = boxes.filter((box) => box.visible).sort((a, b) => a.top - b.top);
    for (let i = 1; i < sorted.length; i++)
      expect(sorted[i].top).toBeGreaterThanOrEqual(sorted[i - 1].bottom - 0.5);
  }

  await page.goto("/tests/browser/workspace/project-workspace-navigation.html?session-preview=1");
  await page.setViewportSize({ width: 1280, height: 900 });
  const tabs = page.locator("[data-title-tab-id]");
  const discussions = page.locator("aside").getByRole("button", { name: /^Discussion / });
  await discussions.first().click();
  await expect(tabs.first()).toBeVisible();
  let titleBefore = 0;
  for (const density of ["compact", "comfortable", "touch"] as const) {
    await setDensity(density);
    const compact = await resolvePx(page, "var(--ui-control-height-compact)");
    await measure(tabs, compact, `${density} title tab`);
    const bar = await tabs.first().evaluate((tab) => {
      for (let el: HTMLElement | SVGElement | null = tab; el; el = el.parentElement)
        if (el.style.height || el.style.minHeight) return el.getBoundingClientRect().height;
      return 0;
    });
    expect(bar, `${density} title bar`).toBeGreaterThanOrEqual(compact + 8 - 0.5);
    expect(bar).toBeGreaterThanOrEqual(titleBefore);
    titleBefore = bar;
    await measure(discussions, compact, `${density} session row`);
    expect(await clipped(tabs), `${density} title tabs clip text`).toEqual([]);
    expect(await clipped(discussions), `${density} session rows clip text`).toEqual([]);
  }
});

test("a focused inline action shows one local focus cue and the host only tints", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/workspace/project-workspace-navigation.html?layout=1");
  await page.setViewportSize({ width: 1280, height: 900 });
  const rail = page.locator('[data-side-pane="rail"]');
  await rail.evaluate((element) => {
    element.style.width = "260px";
  });
  await rail.getByRole("button", { name: /^Activity/ }).click();
  await expect(rail.locator("[data-live-agent-card]").first()).toBeVisible();
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const slot = rail.locator("[data-rail-section-actions]").first();
    const host = slot.locator("..");
    const action = slot.locator("button").first();
    await action.focus();
    // Keyboard modality so :focus-visible applies to the focused control.
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(action).toBeFocused();
    const cues = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement;
      const hostElement = active.closest<HTMLElement>("[data-action-host]")!;
      const cue = (element: HTMLElement) => {
        const style = getComputedStyle(element);
        return {
          outline: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0,
          shadow: style.boxShadow !== "none",
          tint: style.backgroundImage !== "none",
        };
      };
      return {
        visible: document.querySelectorAll(":focus-visible").length,
        host: cue(hostElement),
        action: cue(active),
      };
    });
    expect(cues.visible, `${theme} one :focus-visible owner`).toBe(1);
    expect(cues.host.outline, `${theme} host draws no outline`).toBe(false);
    expect(cues.host.shadow, `${theme} host draws no ring shadow`).toBe(false);
    expect(cues.host.tint, `${theme} host tints while an inline action is focused`).toBe(true);
    expect(cues.action.outline || cues.action.shadow, `${theme} action owns the focus ring`).toBe(
      true,
    );
    await expect(host).toBeVisible();
  }
});
