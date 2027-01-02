import { expect, test, type Locator, type Page } from "@playwright/test";

test("project waits remain visible in expanded and compact navigation", async ({
  page,
}, testInfo) => {
  await installNavigationFixture(page);
  const fixture = "/tests/browser/app-shell/compact-navigation.html?waitingRail";
  const evidenceDir = process.env.BYCODA_PROJECT_WAIT_EVIDENCE;
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 800 });
      for (const mode of ["expanded", "compact"]) {
        await page.goto(`${fixture}${mode === "expanded" ? "&expandedRail" : ""}`);
        await page.evaluate(
          (light) => document.documentElement.classList.toggle("theme-light", light),
          theme === "light",
        );
        const compact = page.getByRole("button", { name: "Projects and groups", exact: true });
        const rail =
          mode === "expanded"
            ? page.locator('[data-side-pane="rail"]')
            : page.getByRole("dialog", { name: "Projects and groups" });
        if (mode === "compact") {
          await expect(compact).toHaveAccessibleDescription("Waiting");
          await expect(compact.locator("svg.lucide-clock")).toBeVisible();
          await compact.click();
        }
        const project = rail.locator('[data-project-path="/fixture/service"]');
        const group = rail.locator('[data-project-group="product"] [data-group-row]');
        for (const row of [project, group]) {
          await expect(row.locator("[data-project-working-indicator]")).toBeVisible();
          await expect(row.getByRole("img", { name: "Waiting" })).toBeVisible();
        }
        if (evidenceDir) {
          const screenshot = `project-waiting-${mode}-${theme}-${width}.png`;
          await page.screenshot({ path: `${evidenceDir}/${screenshot}` });
          await testInfo.attach(screenshot, {
            path: `${evidenceDir}/${screenshot}`,
            contentType: "image/png",
          });
        }
      }
    }
  }
});

test("sidebar toggle shows all three fitted pane states", async ({ page }, testInfo) => {
  await installNavigationFixture(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    for (const [state, params, label, icon] of [
      ["rail-only", "&closed", "Show sidebar", "SidebarRail"],
      ["full", "&expandedRail", "Collapse to rail", "SidebarFull"],
      ["rail-panel", "", "Hide panel", "SidebarRailPanel"],
      ["expanded-rail-only", "&closed&expandedRail", "Show panel", "SidebarFull"],
      ["full-with-hidden-rail-setting", "&expandedRail&hiddenRail", "Hide sidebar", "SidebarFull"],
    ] as const) {
      await page.goto(`/tests/browser/app-shell/compact-navigation.html?titleBar${params}`);
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      const toggle = page
        .locator("[data-title-lead]")
        .getByRole("button", { name: label, exact: true });
      await expect(toggle).toBeVisible();
      await expect(toggle).not.toHaveAttribute("aria-pressed");
      const glyph = toggle.locator("svg");
      await expect(glyph).toHaveCSS("width", "16px");
      await expect(glyph).toHaveAttribute("data-icon", icon);
      const screenshot = `sidebar-toggle-${state}-${theme}.png`;
      const evidenceDir = process.env.BYCODA_SIDEBAR_TOGGLE_EVIDENCE;
      await page.screenshot({
        path: evidenceDir ? `${evidenceDir}/${screenshot}` : testInfo.outputPath(screenshot),
        clip: { x: 0, y: 0, width: 360, height: 36 },
      });
    }
  }
});

test("notification bell lives beside Settings in both left rail modes", async ({ page }) => {
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    for (const [width, expanded] of [
      [1280, true],
      [800, false],
    ] as const) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(
        `/tests/browser/app-shell/compact-navigation.html?notificationBell${expanded ? "&expandedRail" : ""}`,
      );
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      const bell = page.getByRole("button", { name: "Notifications", exact: true });
      const titlebar = page.locator("header.bycoda-titlebar").filter({ has: bell });
      await expect(bell).toHaveCount(1);
      await expect(titlebar).toHaveCount(1);
      await expect(bell).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(bell).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
      await expect(
        page
          .locator("[data-sidebar-account-footer]")
          .getByRole("button", { name: "Settings", exact: true })
          .first(),
      ).toBeVisible();
      await expect(bell.locator("[data-notification-badge]")).toBeVisible();
      await expect(bell.locator("[data-notification-badge]")).toHaveText("");
      await expect(bell).toHaveAccessibleDescription("9");
      const bounds = (await bell.boundingBox())!;
      const glyph = (await bell.locator("svg").boundingBox())!;
      const badge = (await bell.locator("[data-notification-badge]").boundingBox())!;
      expect(badge.x).toBeGreaterThanOrEqual(glyph.x + glyph.width / 2);
      expect(badge.y).toBeGreaterThanOrEqual(bounds.y);
      expect(badge.y + badge.height).toBeLessThanOrEqual(glyph.y + glyph.height / 2 + 2);
      expect(badge.x + badge.width).toBeLessThanOrEqual(bounds.x + bounds.width);
      expect(bounds.x).toBeGreaterThan(width / 2);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(60);
      await page.screenshot({ path: `temp/verification/notification-bell/${theme}-${width}.png` });
      await bell.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("dialog", { name: "Notifications", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(bell).toBeFocused();
    }
  }
});

test("a capped notification count stays inside the bell beside Settings", async ({ page }) => {
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    for (const [width, expanded] of [
      [1280, true],
      [800, false],
    ] as const) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(
        `/tests/browser/app-shell/compact-navigation.html?notificationBell&notificationCount=120${expanded ? "&expandedRail" : ""}`,
      );
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      const bell = page.getByRole("button", { name: "Notifications", exact: true });
      await expect(bell.locator("[data-notification-badge]")).toBeVisible();
      await expect(bell.locator("[data-notification-badge]")).toHaveText("");
      await expect(bell).toHaveAccessibleDescription("120");
      const layoutBtn = page.getByRole("button", { name: "Layout", exact: true });
      const badge = (await bell.locator("[data-notification-badge]").boundingBox())!;
      const bellBounds = (await bell.boundingBox())!;
      const layoutBounds = (await layoutBtn.boundingBox())!;
      expect(badge.x + badge.width).toBeLessThanOrEqual(bellBounds.x + bellBounds.width);
      expect(badge.y).toBeGreaterThanOrEqual(bellBounds.y);
      // The capped badge must not overlap the adjacent title-bar control.
      const overlapsAdjacent =
        badge.x < layoutBounds.x + layoutBounds.width &&
        layoutBounds.x < badge.x + badge.width &&
        badge.y < layoutBounds.y + layoutBounds.height &&
        layoutBounds.y < badge.y + badge.height;
      expect(overlapsAdjacent).toBe(false);
      await page.screenshot({
        path: `temp/verification/notification-bell/capped-${theme}-${width}.png`,
      });
    }
  }
});

test("notification bell updates only the count when a notification arrives", async ({ page }) => {
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/tests/browser/app-shell/compact-navigation.html?notificationBell");
  const bell = page.getByRole("button", { name: "Notifications", exact: true });
  const glyph = bell.locator("svg");
  const bounds = await bell.boundingBox();
  const glyphBounds = await glyph.boundingBox();
  await page.getByRole("button", { name: "Add fixture notification" }).click();
  await expect(bell).toHaveAccessibleDescription("10");
  await expect(bell.locator("[data-notification-badge]")).toBeVisible();
  await expect(bell.locator("[data-notification-badge]")).toHaveText("");
  await expect(glyph).toHaveCSS("transform", "none");
  expect(await bell.boundingBox()).toEqual(bounds);
  expect(await glyph.boundingBox()).toEqual(glyphBounds);
});

test("Windows application menu exposes separate window and tray actions", async ({
  page,
}, info) => {
  await installNavigationFixture(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { get: () => "Win32" });
  });
  for (const theme of ["light", "dark"]) {
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 720 });
      await page.goto("/tests/browser/app-shell/compact-navigation.html?applicationMenu");
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await page.getByRole("button", { name: "Application menu" }).click();
      const menu = page.getByRole("menu", { name: "Application menu" });
      await expect(menu.getByRole("menuitem", { name: /^Close window/ })).toBeVisible();
      await expect(
        menu.getByRole("menuitem", { name: "Minimize to tray", exact: true }),
      ).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: "Quit", exact: true })).toBeVisible();
      await menu.screenshot({ path: info.outputPath(`window-menu-${theme}-${width}.png`) });
    }
  }
});

test("application menu keeps navigation in reach and groups secondary actions", async ({
  page,
}, info) => {
  await installNavigationFixture(page);
  for (const theme of ["light", "dark"]) {
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 720 });
      await page.goto("/tests/browser/app-shell/compact-navigation.html?applicationMenu");
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      const trigger = page.getByRole("button", { name: "Application menu" });
      await trigger.click();
      const menu = page.getByRole("menu", { name: "Application menu" });
      await menu.screenshot({ path: info.outputPath(`application-menu-${theme}-${width}.png`) });
      await expect(menu.getByText("Check for Updates…")).toHaveCount(0);
      await expect(menu.getByText("Usage guide")).toHaveCount(0);
      await expect(menu.getByText("Take the tour")).toHaveCount(0);
      await expect(menu.getByText("New terminal", { exact: true })).toHaveCount(0);
      await expect(menu.getByRole("menuitem", { name: /^Inbox/ })).toContainText(
        /Ctrl\+Shift\+I|⌘⇧I/,
      );
      await expect(menu.getByRole("menuitem", { name: /^Notes/ })).toContainText(
        /Ctrl\+Shift\+L|⌘⇧L/,
      );
      await expect(menu.getByRole("menuitem", { name: "Layout", exact: true })).toBeVisible();
      await menu.getByRole("menuitem", { name: /^Notes/ }).click();
      await expect(page.getByLabel("Selected action")).toHaveText("Notes");
      await trigger.click();
      await page.keyboard.press("End");
      // On Windows, Quit, Minimize to tray and Close window sit below the Terminal submenu; other
      // platforms end on it.
      const windowActions = await menu
        .getByRole("menuitem", { name: /^(Close window|Minimize to tray|Quit)/ })
        .count();
      for (let step = 0; step < windowActions; step++) await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowRight");
      await page.getByRole("menuitem", { name: /^New terminal/ }).click();
      await expect(page.getByLabel("Selected action")).toHaveText("New Terminal");
    }
  }
  await page.getByRole("button", { name: "Application menu" }).click();
  await page.evaluate(() => {
    const key = "bycoda.keybindingOverrides";
    localStorage.setItem(
      key,
      JSON.stringify({
        "App: Open Inbox": { shortcut: "Option+KeyQ" },
        "App: Open Notes": { disabled: true },
      }),
    );
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  const menu = page.getByRole("menu", { name: "Application menu" });
  await expect(menu.getByRole("menuitem", { name: /^Inbox/ })).toContainText(/Alt\+Q|⌥Q/);
  await expect(menu.getByRole("menuitem", { name: /^Notes/ })).toHaveText("Notes");
});

test("compact rail rotates one quota at a time and pauses during interaction", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => localStorage.setItem("bycoda.language", "en"));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/tests/browser/app-shell/compact-navigation.html?statusBand=limit&titleBar");
  const chip = page.locator('[data-sidebar-usage="rail"] button');
  // The rotation timer starts or stops in an effect after the pointer event. Let it run before the
  // clock jumps, or the jump still fires the old timer.
  const settled = () =>
    page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
  await expect(chip).toHaveAccessibleName("Codex usage details");
  const icon = await chip.locator("svg, img").first().boundingBox();
  const percent = await chip.locator("[data-compact]").boundingBox();
  expect(percent!.y).toBeGreaterThanOrEqual(icon!.y + icon!.height - 1);
  await chip.hover();
  await settled();
  await page.clock.fastForward(12_000);
  await expect(chip).toHaveAccessibleName("Codex usage details");
  await page.mouse.move(400, 400);
  await settled();
  await page.clock.fastForward(12_000);
  await expect(chip).toHaveAccessibleName("Claude Code usage details");
  await expect(chip.locator('[data-compact][data-tone="warning"]')).toBeVisible();
  await chip.focus();
  await page.clock.fastForward(12_000);
  await expect(chip).toBeFocused();
  await expect(chip).toHaveAccessibleName("Claude Code usage details");
});

test("the window has no status band: controls join the title bar and usage the navigation", async ({
  page,
}) => {
  // The fixture's own inert bridge answers the window controls; cached usage stays as seeded.
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("bycoda.language", "en");
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const base = "/tests/browser/app-shell/compact-navigation.html?statusBand=limit&titleBar";
  const band = page.locator("[data-workspace-footer]");
  const controls = page.locator("[data-titlebar-controls]");
  const chips = (scope: Locator) => scope.getByRole("button", { name: /usage details/ });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 800 });

    // Opening the session pane must not cost a row for usage.
    await page.goto(base);
    await expect(controls.locator('[data-usage-guide="terminal-toggle"]')).toBeVisible();
    await expect(band).toBeHidden();
    await expect(
      controls.getByRole("button", { name: "Conversation tools", exact: true }),
    ).toBeVisible();
    await expect(controls.locator('[data-workspace-control="refresh"]')).toBeHidden();
    const orderXs = await Promise.all([
      controls.locator('[data-usage-guide="terminal-toggle"]').boundingBox(),
      controls.getByRole("button", { name: "Conversation tools", exact: true }).boundingBox(),
      controls.locator("[data-layout-control] button").boundingBox(),
      controls.locator('[data-workspace-control="more"]').boundingBox(),
    ]);
    expect(orderXs.every(Boolean)).toBe(true);
    expect(orderXs[0]!.x).toBeLessThan(orderXs[1]!.x);
    expect(orderXs[1]!.x).toBeLessThan(orderXs[2]!.x);
    expect(orderXs[2]!.x).toBeLessThan(orderXs[3]!.x);
    await expect(chips(controls)).toHaveCount(0);
    const rail = page.locator('[data-sidebar-usage="rail"]');
    await expect(page.locator('[data-sidebar-usage="pane"]')).toHaveCount(0);
    await expect(chips(rail)).toHaveCount(1);
    await expect(rail.locator('[data-compact][data-tone="danger"]')).toBeVisible();
    expect(await rail.evaluate((node) => node.scrollWidth <= node.parentElement!.clientWidth)).toBe(
      true,
    );
    await controls.locator('[data-workspace-control="more"]').click();
    const menu = page.getByRole("menu", { name: "Workspace controls", exact: true });
    for (const name of ["Refresh current view", "Sounds", "Full screen"])
      await expect(menu.locator(`[role^="menuitem"][aria-label="${name}"]`)).toBeVisible();
    await page.keyboard.press("Escape");
    expect(await fits()).toBe(true);

    // Single chat in the title bar: Settle -> Terminal -> Conversation tools -> Split panes -> one ... menu.
    await page.goto(`${base}&chatActions`);
    const header = page.locator("header.bycoda-titlebar");
    const settleButton = header.getByRole("button", { name: "Settle", exact: true });
    await expect(settleButton).toBeVisible();
    await expect(header.getByRole("button", { name: "More actions", exact: true })).toHaveCount(0);
    await expect(controls.locator('[data-workspace-control="more"]')).toHaveCount(1);
    const fullOrderXs = await Promise.all([
      settleButton.boundingBox(),
      controls.locator('[data-usage-guide="terminal-toggle"]').boundingBox(),
      controls.getByRole("button", { name: "Conversation tools", exact: true }).boundingBox(),
      controls.locator("[data-layout-control] button").boundingBox(),
      controls.locator('[data-workspace-control="more"]').boundingBox(),
    ]);
    expect(fullOrderXs.every(Boolean)).toBe(true);
    for (let index = 0; index < fullOrderXs.length - 1; index++)
      expect(fullOrderXs[index]!.x).toBeLessThan(fullOrderXs[index + 1]!.x);
    await controls.locator('[data-workspace-control="more"]').click();
    const mergedMenu = page.getByRole("menu", { name: "Workspace controls", exact: true });
    for (const name of [
      "Find",
      "Notes",
      "Copy link",
      "Refresh current view",
      "Sounds",
      "Full screen",
    ])
      await expect(mergedMenu.locator(`[role^="menuitem"][aria-label="${name}"]`)).toBeVisible();
    await page.keyboard.press("Escape");
    expect(await fits()).toBe(true);

    // Compact rail alone: one button, for the provider at its limit, opening its details.
    await page.goto(`${base}&closed`);
    await expect(chips(rail)).toHaveCount(1);
    await expect(rail.locator('[data-usage-attention="danger"]')).toBeVisible();
    await expect(chips(controls)).toHaveCount(0);
    await chips(rail).click();
    await expect(page.getByRole("dialog", { name: "Codex usage details" })).toBeVisible();
    await page.keyboard.press("Escape");

    // Wide sidebar: one mark per provider in the account footer.
    await page.goto(`${base}&hiddenRail`);
    const footer = page.locator('[data-sidebar-usage="footer"]');
    await expect(chips(footer)).toHaveCount(2);
    await expect(footer.locator('[data-usage-attention="warning"]')).toBeVisible();
    await expect(footer.locator('[data-usage-attention="danger"]')).toBeVisible();

    // Expanded rail: its footer fits one mark, and keeps the provider at its limit.
    await page.goto(`${base}&expandedRail`);
    await expect(chips(footer)).toHaveCount(1);
    await expect(footer.locator('[data-usage-attention="danger"]')).toBeVisible();
    // Opening a non-conversation view (Inbox) hides terminal controls but keeps provider usage in the footer.
    await page.locator('[data-usage-guide="rail-inbox"]').click();
    await expect(controls.locator('[data-usage-guide="terminal-toggle"]')).toHaveCount(0);
    await expect(chips(footer)).toHaveCount(1);
    await expect(footer.locator('[data-usage-attention="danger"]')).toBeVisible();

    // No navigation on screen: the bell and usage join the title bar controls.
    await page.goto(`${base}&hiddenRail&closed`);
    await expect(page.locator("[data-sidebar-usage]")).toHaveCount(0);
    await expect(
      controls.getByRole("button", { name: "Notifications", exact: true }),
    ).toBeVisible();
    await expect(chips(controls)).toHaveCount(1);
    await expect(controls.locator('[data-usage-attention="danger"]')).toBeVisible();
    await expect(controls.locator('[data-usage-guide="terminal-toggle"]')).toBeVisible();
    await expect(band).toBeHidden();
    expect(await fits()).toBe(true);
  }
});

async function installNavigationFixture(page: Page) {
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("bycoda.language", "en");
    const fixture = new URLSearchParams(location.search);
    const projectName = fixture.get("pickerProject");
    const paneWidth = fixture.get("pickerPane");
    if (projectName)
      localStorage.setItem(
        "bycoda:tab-group:labels",
        JSON.stringify({ "/fixture/bycoda": projectName }),
      );
    if (paneWidth) localStorage.setItem("bycoda.sessionSidebarWidth", paneWidth);
    if (new URLSearchParams(location.search).has("railPolish"))
      localStorage.setItem("bycoda.projectRailWidth", "320");
    Object.assign(window, {
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        metadata: {
          currentWebview: { label: "fixture" },
          currentWindow: { label: "fixture" },
        },
        transformCallback: () => 1,
        invoke: async (
          command: string,
          args?: { method?: string; kind?: string; cwd?: string },
        ) => {
          if (new URLSearchParams(location.search).has("linkGithub")) {
            if (command === "git_github_repo") return "acme/widgets";
            if (command === "git_github_work_items") {
              const pr = args?.kind === "pr";
              return [
                {
                  kind: pr ? "pr" : "issue",
                  number: pr ? 27 : 12,
                  title: pr ? "Build Docker images" : "Update Docker documentation",
                  repo: "acme/widgets",
                  url: `https://github.com/acme/widgets/${pr ? "pull/27" : "issues/12"}`,
                  state: "open",
                  updatedAt: "2026-11-24T09:00:00Z",
                  labels: [],
                  assignees: [],
                  draft: false,
                },
              ];
            }
          }
          if (
            command === "session_list_recent" &&
            new URLSearchParams(location.search).has("railPolish")
          )
            return Array.from({ length: 9 }, (_, index) => ({
              id: `discussion-${index}`,
              cwd: "/fixture/bycoda",
              harness: "codex",
              model: "gpt-6.1",
              runtimeMode: "supervised",
              title:
                index === 0
                  ? "Review compact navigation and unified search"
                  : `Product discussion ${index + 1}`,
              createdAt: Date.now() - index * 60000,
              updatedAt: Date.now() - index * 60000,
            }));
          if (command === "git_submodules" && fixture.has("gitCompact"))
            return ["core-pack", "api/dto", "web/dto"];
          const compact = fixture.has("gitCompact");
          const fileNames =
            compact && args?.cwd?.endsWith("/dto")
              ? []
              : compact && args?.cwd?.endsWith("/core-pack")
                ? ["Button.tsx"]
                : ["Sidebar.tsx", "Tabs.tsx", "theme.css"];
          if (command === "git_diff_stats" && compact)
            return {
              files: fileNames.length,
              additions: fileNames.length * 12,
              deletions: fileNames.length * 2,
            };
          if (command === "git_diff_stats")
            return new URLSearchParams(location.search).has("railPolish")
              ? { files: 3, additions: 364, deletions: 12 }
              : { files: 0, additions: 0, deletions: 0 };
          if (command === "git_diff_index" || command === "git_diff_files")
            return {
              repository: true,
              branch: compact && args?.cwd?.endsWith("-wt") ? "ai-features" : "main",
              conflicts: [],
              operation: null,
              files: new URLSearchParams(location.search).has("railPolish")
                ? fileNames.map((name, index) => ({
                    path: compact ? `${args?.cwd}/${name}` : `/fixture/file-${index}.ts`,
                    relative: compact ? name : `file-${index}.ts`,
                    status: "modified",
                    additions: compact ? 12 : index === 0 ? 364 : 0,
                    deletions: compact ? 2 : index === 0 ? 12 : 0,
                    staged: fixture.has("gitCompact") && index === 0,
                    unstaged: !fixture.has("gitCompact") || index !== 0,
                  }))
                : [],
              additions: compact ? fileNames.length * 12 : fixture.has("railPolish") ? 364 : 0,
              deletions: compact ? fileNames.length * 2 : fixture.has("railPolish") ? 12 : 0,
              ahead: 0,
              behind: 0,
              upstream: null,
            };
          if (command === "git_branches") return { current: "main", detached: false, branches: [] };
          if (command === "git_worktrees")
            return {
              defaultRoot: "/fixture",
              worktrees: new URLSearchParams(location.search).has("pickerWidth")
                ? [
                    {
                      path: "/fixture/bycoda",
                      branch: "main",
                      isMain: true,
                      head: "abcdef",
                      locked: false,
                      prunable: false,
                      missing: false,
                      dirty: false,
                      unpushed: 0,
                      sessionIds: [],
                    },
                    {
                      path: "/fixture/bycoda-wt",
                      branch: fixture.get("pickerBranch") ?? "main",
                      isMain: false,
                      head: "abcdef",
                      locked: false,
                      prunable: false,
                      missing: false,
                      dirty: false,
                      unpushed: 0,
                      sessionIds: [],
                    },
                  ]
                : [],
            };
          if (command === "git_status") return { files: [], branch: "main" };
          if (command === "remote_machines")
            return [
              {
                id: "fixture-host",
                name: "This computer (local sync)",
                localHost: true,
                endpoint: "http://127.0.0.1:9999",
                environmentId: "fixture-environment",
              },
            ];
          if (command === "remote_request") {
            if (args?.method === "environment.describe") return { capabilities: ["crews.v1"] };
            if (args?.method === "projects.list")
              return ["bycoda", "mobile", "service"].map((name) => ({
                id: name,
                name,
                cwd: `/fixture/${name}`,
              }));
            if (args?.method === "crews.list")
              return {
                definitions: new URLSearchParams(location.search).has("railPolish")
                  ? [
                      {
                        id: "navigation-crew",
                        name: "Product Team",
                        projectId: "bycoda",
                        updatedAt: 1,
                        policy: {
                          preset: "balanced",
                          maxParallel: 2,
                          maxAssignments: 8,
                          maxRunMinutes: 30,
                          allowUnknownCost: true,
                          allowSubagents: false,
                        },
                        agents: [
                          {
                            id: "lead",
                            name: "Lead",
                            role: "coordinator",
                            selection: "fixed",
                            instructions: "Coordinate",
                            candidates: [],
                          },
                        ],
                      },
                    ]
                  : [],
                agents: [],
                runs: [],
              };
            if (args?.method === "models.list") return { models: {}, errors: {} };
            return [];
          }
          if (command === "plugin:event|listen") return 1;
          if (command === "plugin:window|is_visible" || command === "plugin:window|is_focused")
            return true;
          return [];
        },
      },
    });
  });
}

test("workspace picker keeps clinic and master in full with clean monogram spacing", async ({
  page,
}, testInfo) => {
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const header = page.locator("[data-workspace-header]");
  const pane = page.locator('[data-side-pane="workspace"]');
  const picker = header.getByRole("button", { name: "Switch worktree", exact: true });
  const geometries = [];
  for (const [width, paneWidth] of [
    [1000, 450],
    [800, 400],
    [1280, 337],
  ]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(
      `/tests/browser/app-shell/compact-navigation.html?pickerWidth&pickerProject=clinic&pickerBranch=master&pickerPane=${paneWidth}`,
    );
    await expect(pane).toHaveCSS("width", `${paneWidth}px`);
    await expect(picker.getByText("master", { exact: true })).toBeVisible();
    for (const theme of ["dark", "light"]) {
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await header.screenshot({
        path: testInfo.outputPath(`switcher-${theme}-${width}-pane-${paneWidth}.png`),
      });
    }
    geometries.push(
      await picker.evaluate((button) => ({
        gap: getComputedStyle(button).columnGap,
        decorations: button.querySelectorAll("[data-workspace-copy-decoration]").length,
        names: ["clinic", "master"].map((name) => {
          const labels = [...button.querySelectorAll("span")].filter(
            (span) => span.textContent === name,
          );
          return (
            labels.length > 0 &&
            labels.every((span) => span.clientWidth > 0 && span.scrollWidth <= span.clientWidth)
          );
        }),
      })),
    );
  }
  for (const geometry of geometries)
    expect(geometry).toEqual({ gap: "8px", decorations: 1, names: [true, true] });
});

test("workspace picker contains its rendered children at narrow widths", async ({
  page,
}, testInfo) => {
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  const pane = page.locator('[data-side-pane="workspace"]');
  const cases = [];
  for (const hiddenRail of [false, true]) {
    for (const width of hiddenRail ? [244, 337, 416] : [180, 244, 337, 416]) {
      const name = width === 180 ? "WWWWWW" : "clinic";
      await page.goto(
        `/tests/browser/app-shell/compact-navigation.html?pickerWidth&pickerProject=${name}&pickerBranch=master&pickerPane=${width}${hiddenRail ? "&hiddenRail" : ""}`,
      );
      await expect(pane).toHaveCSS("width", `${width}px`);
      const header = pane.locator(
        hiddenRail ? ".sidebar-project-picker" : "[data-workspace-header]",
      );
      const picker = header.getByRole("button", { name: "Switch worktree", exact: true });
      await expect(picker.getByText("master", { exact: true })).toBeAttached();
      const next = hiddenRail
        ? header.locator("[data-sidebar-tool-row] button:visible").first()
        : header.getByRole("button", {
            name: width < 280 ? "More actions" : "Search sessions",
            exact: true,
          });
      await expect(next).toBeVisible();
      if (hiddenRail)
        await expect(header.getByRole("button", { name: /^Switch project/ })).toBeVisible();
      for (const theme of ["dark", "light"]) {
        await page.evaluate(
          (light) => document.documentElement.classList.toggle("theme-light", light),
          theme === "light",
        );
        await header.screenshot({
          path: testInfo.outputPath(
            `containment-${hiddenRail ? "hidden-rail" : "main"}-${theme}-${width}.png`,
          ),
        });
      }
      const child = (await picker.locator(":scope > :last-child").boundingBox())!;
      const box = (await picker.boundingBox())!;
      cases.push({
        context: `${hiddenRail ? "hidden rail" : "main"} at ${width}px`,
        childEnd: child.x + child.width,
        pickerEnd: box.x + box.width,
        nextStart: (await next.boundingBox())!.x,
      });
    }
  }
  for (const { context, childEnd, pickerEnd, nextStart } of cases) {
    expect.soft(childEnd, context).toBeLessThanOrEqual(pickerEnd + 0.5);
    expect.soft(childEnd, context).toBeLessThanOrEqual(nextStart + 0.5);
  }
});

test("workspace picker shortens long names in the middle, branch first", async ({ page }) => {
  await installNavigationFixture(page);
  const header = page.locator("[data-workspace-header]");
  const picker = header.getByRole("button", { name: "Switch worktree", exact: true });
  const project = "clinic-platform-integration";
  const branch = "feature/rework-workspace-switcher-master";
  const label = (name: string) => picker.getByText(name, { exact: true }).locator("xpath=..");
  async function openPane(width: number) {
    await page.goto(
      `/tests/browser/app-shell/compact-navigation.html?pickerWidth&pickerProject=${project}&pickerBranch=${branch}&pickerPane=${width}`,
    );
    await expect(page.locator('[data-side-pane="workspace"]')).toHaveCSS("width", `${width}px`);
    await expect(label(branch)).toBeAttached();
    await page.evaluate(() => document.fonts.ready);
  }

  async function expectMiddleTruncation(name: string, clipped: boolean) {
    const head = label(name).locator(":scope > [aria-hidden]").first();
    const tail = label(name).locator(":scope > [aria-hidden]").last();
    await expect(head).toHaveText(name.slice(0, -3));
    await expect(tail).toHaveText(name.slice(-3));
    await expect(head).toHaveCSS("text-overflow", "ellipsis");
    expect(await head.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
      clipped,
    );
    expect(await tail.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  }

  await openPane(420);
  await expectMiddleTruncation(project, false);
  await expectMiddleTruncation(branch, true);

  await openPane(300);
  await expectMiddleTruncation(project, true);
  await expectMiddleTruncation(branch, true);

  await openPane(279);
  await expect(picker.locator("[data-workspace-copy-name]")).toBeHidden();
  await expect(picker.locator("[data-workspace-copy-decoration]")).toBeHidden();
});

test("workspace picker uses spare header width before clipping names", async ({
  page,
}, testInfo) => {
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/app-shell/compact-navigation.html?pickerWidth");
  const header = page.locator("[data-workspace-header]");
  const picker = header.getByRole("button", { name: "Switch worktree", exact: true });
  await expect(picker).toContainText("main", { timeout: 90_000 });
  await page.getByRole("tab", { name: "Explorer", exact: true }).click();
  const resize = page.getByRole("separator", { name: "Resize sidebar", exact: true });
  await resize.press("Enter");
  for (let step = 0; step < 3; step++) await resize.press("Shift+ArrowRight");
  await resize.blur();
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 800 });
      await header.screenshot({ path: testInfo.outputPath(`picker-${theme}-${width}.png`) });
      const labels = await picker.locator("span").evaluateAll((elements) =>
        elements
          .filter((element) => element.textContent === "bycoda" || element.textContent === "main")
          .map((element) => ({
            text: element.textContent,
            clipped: element.scrollWidth > element.clientWidth + 1,
          })),
      );
      expect([...new Set(labels.map((label) => label.text))]).toEqual(["bycoda", "main"]);
      expect(labels.filter((label) => label.clipped)).toEqual([]);
      const bounds = (await header.boundingBox())!;
      for (const control of await header.getByRole("button").all()) {
        if (!(await control.isVisible())) continue;
        const box = (await control.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(bounds.x);
        expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
      }
    }
  }
  // The tools stay inline down to 280px; widen then narrow below 280px to test overflow.
  await page.setViewportSize({ width: 1280, height: 800 });
  await resize.focus();
  for (let step = 0; step < 3; step++) await resize.press("Shift+ArrowRight");
  await resize.blur();
  await page.getByRole("tab", { name: /^Sessions/ }).click();
  await header.getByRole("button", { name: "Search sessions", exact: true }).click();
  const search = header.getByRole("combobox", { name: /^Search sessions/ });
  await expect(search).toBeVisible();
  await search.fill("retained query");
  for (const pane of ["wide", "narrow"]) {
    if (pane === "narrow") {
      await page
        .locator('[data-side-pane="workspace"]')
        .evaluate((element) => element.style.setProperty("width", "260px", "important"));
    }
    await resize.blur();
    if (pane === "narrow") {
      // Keep the active field and query available when the pane narrows.
      await expect(search).toBeVisible();
      await expect(search).toHaveValue("retained query");
      await expect(header.getByRole("button", { name: "More actions", exact: true })).toBeVisible();
    }
    const bounds = (await header.boundingBox())!;
    const queryBounds = (await search.boundingBox())!;
    expect(queryBounds.x + queryBounds.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
    await expect(search).toHaveValue("retained query");
    await header.screenshot({ path: testInfo.outputPath(`picker-search-${pane}.png`) });
  }
});

test("session scrollbar preserves geometry and follows pointer or keyboard interaction", async ({
  page,
}) => {
  await installNavigationFixture(page);
  // One-line rows are short: the window must be shorter than the nine rows to scroll.
  await page.setViewportSize({ width: 1280, height: 320 });
  for (const interaction of ["idle", "hover", "focus"] as const) {
    await page.mouse.move(1200, 300);
    await page.goto("/tests/browser/app-shell/compact-navigation.html");
    const rail = page.locator("[data-session-list-panel]").first();
    await expect(rail).toBeVisible();
    const geometry = await rail.evaluate((element) => ({
      width: element.clientWidth,
      overflow: element.scrollHeight > element.clientHeight,
    }));
    expect(geometry.overflow).toBe(true);
    if (interaction === "hover") await rail.hover({ position: { x: 50, y: 50 } });
    if (interaction === "focus") await rail.locator("[data-session-select]").first().focus();
    // Chromium caches native pseudo computed styles across hover changes. Read
    // each state on a fresh navigation; normal scroll/focus assertions stay live.
    const color = await rail.evaluate(
      (element) => getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor,
    );
    if (interaction === "idle") expect(color).toBe("rgba(0, 0, 0, 0)");
    else expect(color).not.toBe("rgba(0, 0, 0, 0)");
    expect(await rail.evaluate((element) => element.clientWidth)).toBe(geometry.width);
    if (interaction === "focus") {
      const before = await rail.evaluate((element) => element.scrollTop);
      await page.keyboard.press("ArrowDown");
      await expect
        .poll(() => rail.evaluate((element) => element.scrollTop))
        .toBeGreaterThan(before);
    }
  }
});

test("session GitHub link supports suggestions and pasted URLs", async ({ page }) => {
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [theme, width] of [
    ["dark", 1280],
    ["light", 1280],
    ["dark", 800],
    ["light", 800],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/tests/browser/app-shell/compact-navigation.html?linkGithub");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const openDialog = async () => {
      await page.locator("[data-session-card]").first().click({ button: "right" });
      await page.getByRole("menuitem", { name: "Link GitHub issue or PR…" }).click();
    };
    await openDialog();
    const dialog = page.getByRole("dialog", { name: "Link GitHub issue or PR" });
    const field = dialog.getByRole("combobox", { name: "GitHub issue or pull request" });
    await field.fill("Docker");
    const option = page.getByRole("option", { name: /Build Docker images/ });
    await expect(option).toBeVisible();
    await expect(page.getByRole("option", { name: /Update Docker documentation/ })).toBeVisible();
    const link = dialog.getByRole("button", { name: "Link", exact: true });
    expect((await link.boundingBox())!.y).toBeGreaterThan(
      (await option.boundingBox())!.y + (await option.boundingBox())!.height,
    );
    await page.screenshot({ path: `temp/verification/session-github-link/${theme}-${width}.png` });
    if (theme === "light") {
      await field.press("ArrowDown");
      await field.press("ArrowDown");
      await field.press("Enter");
    } else {
      await option.click();
    }
    await link.click();
    await expect(dialog).toBeHidden();
    const output = page.getByLabel("Selected action");
    await expect(output).toHaveText("https://github.com/acme/widgets/pull/27");

    await openDialog();
    await field.fill("https://github.com/acme/widgets/issues/88");
    if (theme === "light") await field.press("Enter");
    else await link.click();
    await expect(dialog).toBeHidden();
    await expect(output).toHaveText("https://github.com/acme/widgets/issues/88");
  }
});

test("session detail closes on ancestor scroll and cancels a pending hover", async ({
  page,
}, testInfo) => {
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/tests/browser/app-shell/compact-navigation.html?activityDate", {
    waitUntil: "domcontentloaded",
  });
  const row = page.locator("[data-session-card]").first();
  await expect(row).toBeVisible({ timeout: 90_000 });
  const select = row.locator("[data-session-select]");
  const detail = page
    .locator('[role="tooltip"]')
    .filter({ hasText: "Review compact navigation and unified search" });
  // Force a real scroll rail without changing row data or hiding the hovered row.
  const rail = page.locator("[data-session-list-panel]").first();
  await rail.evaluate((element) => {
    element.style.height = "220px";
    element.style.flex = "none";
    element.style.overflowY = "auto";
  });
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await rail.evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.mouse.move(1200, 700);
    await row.hover();
    await expect(detail).toBeVisible();
    await expect(detail).toContainText(/Oct 17/);
    await page.screenshot({ path: testInfo.outputPath(`session-detail-open-${theme}.png`) });
    // An unrelated pane scrolling must not dismiss the session's detail.
    await page.locator("main").dispatchEvent("scroll");
    await expect(detail).toBeVisible();
    await rail.evaluate((element) => {
      element.scrollTop = 10;
    });
    await expect(detail).toHaveCount(0);
    await expect(select).not.toHaveAttribute("aria-describedby");
    await page.screenshot({ path: testInfo.outputPath(`session-detail-scrolled-${theme}.png`) });

    await page.mouse.move(1200, 700);
    await row.hover();
    await rail.evaluate((element) => {
      element.scrollTop += 10;
    });
    await page.waitForTimeout(750);
    await expect(detail).toHaveCount(0);

    await select.focus();
    await expect(detail).toBeVisible();
    await select.press("Escape");
    await expect(detail).toHaveCount(0);
    await expect(select).toBeFocused();
    // The next theme focuses the row again, so leave it unfocused.
    await select.blur();
  }
});

test("expanded tool row and compact rail share tool order, including overflow", async ({
  page,
}) => {
  await installNavigationFixture(page);
  const fixture = "/tests/browser/app-shell/compact-navigation.html";
  const labels = (buttons: Locator) =>
    buttons.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")));

  await page.goto(fixture, { waitUntil: "domcontentloaded" });
  const compact = page.locator("[data-compact-rail-actions]");
  await expect(compact.getByRole("button", { name: "Servers", exact: true })).toBeVisible();
  await expect(compact.getByRole("button", { name: "Crews", exact: true })).toHaveCount(0);
  const canonical = (await labels(compact.getByRole("button"))).slice(0, 5);
  expect(canonical).toEqual(["Servers", "Inbox", "Notes", "Workflows", "Assistant"]);

  await page.goto(`${fixture}?expandedRail`, { waitUntil: "domcontentloaded" });
  const rail = page.locator('[data-side-pane="rail"]');
  const tools = rail.locator("[data-sidebar-tool-row]");
  const toolButtons = tools.locator("[data-rail-tool-group] > button:not([aria-haspopup])");
  const overflow = tools.getByRole("button", { name: "More tools", exact: true });
  await expect(toolButtons).toHaveCount(canonical.length);
  expect(await labels(toolButtons)).toEqual(canonical);
  await expect(overflow).toHaveCount(0);
  await expect(tools.locator('[data-usage-guide="rail-tasks"]')).toBeVisible();

  const rows = new Set<number>();
  for (const button of await toolButtons.all()) {
    const bounds = (await button.boundingBox())!;
    expect(bounds.width).toBeGreaterThanOrEqual(28);
    rows.add(bounds.y);
  }
  expect(rows.size).toBe(1);
  const narrowRail = await page.addStyleTag({
    content: '[data-side-pane="rail"] { width: 84px !important; }',
  });
  await expect(overflow).toBeVisible();
  await expect(overflow).toHaveAttribute("data-usage-guide-overflow", /rail-tasks/);
  const inlineAtMinimum = await labels(toolButtons);
  await overflow.press("Enter");
  const menu = page.getByRole("menu", { name: "Workspace tools" });
  await expect(menu).toBeVisible();
  const hidden = await labels(menu.locator("[data-menu-id]"));
  expect([...inlineAtMinimum, ...hidden]).toEqual(canonical);
  await menu.locator('[data-menu-id="tasks"]').click();
  await expect(page.getByLabel("Selected action")).toHaveText("Workflows");
  await expect(menu).toHaveCount(0);
  await expect(overflow).toBeFocused();

  await narrowRail.evaluate((style) => style.remove());
  await page.addStyleTag({ content: '[data-side-pane="rail"] { width: 360px !important; }' });
  await expect(toolButtons).toHaveCount(canonical.length);
  await expect(overflow).toHaveCount(0);
  expect(await labels(toolButtons)).toEqual(canonical);

  const groupBox = (await tools.locator("[data-rail-tool-group]").boundingBox())!;
  const iconBoxes = await Promise.all(
    (await toolButtons.all()).map(async (button) => (await button.locator("svg").boundingBox())!),
  );
  const leftInset = iconBoxes[0].x - groupBox.x;
  const rightInset =
    groupBox.x +
    groupBox.width -
    (iconBoxes[iconBoxes.length - 1].x + iconBoxes[iconBoxes.length - 1].width);
  expect(Math.abs(leftInset - rightInset)).toBeLessThanOrEqual(1);
  for (let index = 0; index < iconBoxes.length - 1; index += 1) {
    const gap = iconBoxes[index + 1].x - (iconBoxes[index].x + iconBoxes[index].width);
    expect(Math.abs(gap - leftInset * 2)).toBeLessThanOrEqual(1.5);
  }
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await tools.screenshot({
      path: `temp/verification/rail-tool-row-center/${theme}.png`,
    });
  }
});

test("standalone sidebar keeps project picker space and single-row tool overflow", async ({
  page,
}) => {
  await installNavigationFixture(page);
  await page.goto("/tests/browser/app-shell/compact-navigation.html?standalonePicker", {
    waitUntil: "domcontentloaded",
  });
  const sidebar = page.locator('[data-side-pane="workspace"]');
  const tools = sidebar.locator("[data-sidebar-tool-row]");
  const header = tools.locator("xpath=../..");
  const picker = header.locator("[data-pane-header-body]");
  const inline = tools.locator("[data-rail-tool-group] > button:not([aria-haspopup])");
  const overflow = tools.getByRole("button", { name: "More tools", exact: true });
  await expect(overflow).toBeVisible();
  await expect(inline).toHaveCount(1);
  expect((await picker.boundingBox())!.width).toBeGreaterThanOrEqual(48);
  await picker.getByRole("button", { name: /^Switch project/ }).click();
  await expect(page.getByRole("dialog", { name: "Project picker" })).toBeVisible();
  await page.keyboard.press("Escape");

  await sidebar.evaluate((node) => {
    node.style.width = "180px";
  });
  await expect(overflow).toBeVisible();
  const project = await picker.getByRole("button", { name: /^Switch project/ }).boundingBox();
  const worktree = await picker.getByRole("button", { name: "Switch worktree" }).boundingBox();
  const toolRow = await tools.boundingBox();
  expect(project!.x + project!.width).toBeLessThanOrEqual(worktree!.x);
  expect(worktree!.x + worktree!.width).toBeLessThanOrEqual(toolRow!.x);
  await overflow.click();
  await expect(
    page
      .getByRole("menu", { name: "Workspace tools" })
      .getByRole("menuitem", { name: "Workflows" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await sidebar.evaluate((node) => {
    node.style.width = "480px";
  });
  await expect(inline).toHaveCount(5);
  await expect(overflow).toHaveCount(0);
  expect(
    new Set(
      await Promise.all(
        (await inline.all()).map(async (button) => (await button.boundingBox())!.y),
      ),
    ).size,
  ).toBe(1);
});

test("compact navigation keeps workspace tabs in place and stacks app tool shortcuts", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/app-shell/compact-navigation.html?badgeCount=8", {
    waitUntil: "domcontentloaded",
  });
  const rail = page.locator("[data-compact-project-rail]");
  await expect(rail).toBeVisible({ timeout: 90_000 });
  const projects = rail.getByRole("button", {
    name: "Projects and groups",
    exact: true,
  });
  const toolNames = ["Servers", "Notes", "Workflows", "Assistant"];
  const tabs = page.locator('aside [role="tablist"][aria-label="Workspace"]');
  // A tab keeps its caption first; Sessions appends its working count.
  const tabNamed = (label: string) =>
    tabs.getByRole("tab", { name: new RegExp("^" + label + "(,|$)") });
  await expect(rail.getByRole("tab")).toHaveCount(0);
  await expect(projects).toHaveCount(1);
  await expect(rail.locator('button[aria-label^="Switch project"]')).toHaveCount(0);
  await expect(tabNamed("Sessions")).toBeVisible();
  await expect(tabs.locator("[data-workspace-working-count]")).toHaveText("8");
  await expect(rail.getByRole("button", { name: "Tools", exact: true })).toHaveCount(0);
  await expect(page.locator("[data-compact-tools-flyout]")).toHaveCount(0);

  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [1280, 800, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(projects).toBeInViewport();
      let previousBottom = 0;
      for (const name of toolNames) {
        const tool = rail.getByRole("button", { name, exact: true });
        await expect(tool).toBeInViewport();
        expect((await tool.innerText()).trim()).toBe("");
        const bounds = (await tool.boundingBox())!;
        expect(bounds.y).toBeGreaterThanOrEqual(previousBottom);
        previousBottom = bounds.y + bounds.height;
      }
      const recovery = rail.getByRole("button", { name: "Recovered sessions (8)", exact: true });
      const recent = rail.getByRole("button", { name: "All sessions", exact: true });
      await expect(recovery).toBeInViewport();
      await expect(recent).toBeInViewport();
      expect(await recovery.locator("svg").innerHTML()).not.toBe(
        await recent.locator("svg").innerHTML(),
      );
      // The collapsed rail is icon-only: the name lives in the accessible name and tooltip.
      expect((await projects.textContent())?.trim()).toBe("");
      await expect(projects).toHaveAttribute("aria-label", "Projects and groups");
      for (const label of ["Sessions", "Explorer", "Changes"]) {
        const tab = tabNamed(label);
        await expect(tab).toBeVisible();
        // Compact tabs prioritize the name. The smallest panes keep the icon.
        await expect(
          tab.locator(".workspace-tab-icon:visible, .workspace-tab-content:visible").first(),
        ).toBeVisible();
        if (await tab.locator(".workspace-tab-content").isVisible()) {
          const labelBounds = await tab
            .locator(".workspace-tab-content > span")
            .first()
            .evaluate((element) => ({
              available: element.clientWidth,
              content: element.scrollWidth,
            }));
          expect(
            labelBounds.content,
            `${label} caption must remain readable beside its badge`,
          ).toBeLessThanOrEqual(labelBounds.available);
        }
      }
      const initialTabs = await tabs.boundingBox();
      const workspaceHeader = (await page.locator("[data-workspace-header]").boundingBox())!;
      expect(workspaceHeader.y + workspaceHeader.height).toBeLessThanOrEqual(initialTabs!.y + 1);
      await tabNamed("Explorer").click();
      await expect(tabNamed("Explorer")).toHaveAttribute("aria-selected", "true");
      expect(await tabs.boundingBox()).toEqual(initialTabs);
      await tabNamed("Sessions").click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: testInfo.outputPath(`navigation-${theme}-${width}.png`),
      });
      await projects.click();
      const popup = page.locator("[data-project-navigation-flyout]");
      await expect(popup.getByText("Product team", { exact: true }).first()).toBeVisible();
      await expect(
        popup.getByRole("navigation", { name: "Workspace tools", exact: true }),
      ).toHaveCount(0);
      await expect(popup.getByText("View on GitHub", { exact: true })).toHaveCount(0);
      const bounds = await popup.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      await page.screenshot({
        path: testInfo.outputPath(`projects-${theme}-${width}.png`),
      });
      await page.keyboard.press("Escape");
      await expect(projects).toBeFocused();
      for (const name of ["Notes", "Servers", "Workflows"]) {
        await rail.getByRole("button", { name, exact: true }).click();
        await expect(page.getByLabel("Selected action")).toHaveText(name);
      }
    }
  }
  await page.setViewportSize({ width: 800, height: 360 });
  const actions = rail.locator("[data-compact-rail-actions]");
  expect(await actions.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
    true,
  );
  const settings = rail.getByRole("button", { name: "Settings", exact: true });
  await expect(settings).toBeInViewport();
  await rail.getByRole("button", { name: "All sessions", exact: true }).scrollIntoViewIfNeeded();
  await expect(rail.getByRole("button", { name: "All sessions", exact: true })).toBeInViewport();
  await expect(settings).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("navigation-light-800-short.png") });
  await page.setViewportSize({ width: 1000, height: 800 });
  await rail.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(page.getByLabel("Selected action")).toHaveText("Inbox");
  await rail.getByRole("button", { name: "Workspace", exact: true }).click();
  await expect(tabs).toBeVisible();

  await page.getByRole("button", { name: "Hide session list", exact: true }).click();
  await expect(tabs).toHaveCount(0);
  const workspace = rail.getByRole("button", {
    name: "Workspace",
    exact: true,
  });
  await expect(workspace).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("workspace-closed-light-1000.png"),
  });
  await workspace.click();
  await expect(tabs).toBeVisible();
  await expect(rail.getByRole("tab")).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("workspace-temporary-light-1000.png"),
  });
  await workspace.click();
  await expect(tabs).toHaveCount(0);
  await workspace.click();
  await expect(tabs).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tabs).toHaveCount(0);
  await page.getByRole("button", { name: "Pin session list", exact: true }).click();
  await expect(tabs).toBeVisible();

  // Search moved to the window title bar; the compact rail no longer carries it.
  await expect(rail.getByRole("button", { name: "Search", exact: true })).toHaveCount(0);
  // "Search sessions" is an inline filter of the session list now, not the shared dialog.
  const moreActions = page.getByRole("button", { name: "More actions", exact: true });
  if (await moreActions.isVisible()) {
    await moreActions.click();
    await page.getByRole("button", { name: "Search sessions", exact: true }).click();
  } else {
    await page.getByRole("button", { name: "Search sessions", exact: true }).click();
  }
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Search sessions" })).toBeFocused();
  await page.keyboard.type("zzz-no-such-conversation");
  await expect(page.getByText("No matching sessions")).toBeVisible();
  await page.getByRole("button", { name: /^Search all conversations/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("radio", { name: "Sessions", exact: true })).toBeChecked();
  await page.screenshot({
    path: testInfo.outputPath("shared-conversation-search.png"),
  });
  expect(errors).toEqual([]);
});

test("workspace header keeps location before session tools and holds no window navigation", async ({
  page,
}, testInfo) => {
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const project of [false, true]) {
    await page.goto(
      `/tests/browser/app-shell/compact-navigation.html?lastSessionsHeader${project ? "&projectHeader" : ""}`,
      { waitUntil: "domcontentloaded" },
    );
    const header = page.locator("[data-workspace-header]");
    await expect(header).toBeVisible({ timeout: 90_000 });
    const title = project
      ? header
          .getByRole("button", { name: "Switch worktree", exact: true })
          .getByText("bycoda", { exact: true })
      : header.getByText("All sessions", { exact: true });
    // Back, Forward and the sidebar toggle live in the window title bar, not the pane or rail.
    const windowControls = ["Back", "Forward", "Toggle sidebar"];
    for (const name of windowControls) {
      await expect(header.getByRole("button", { name, exact: true })).toHaveCount(0);
      await expect(
        page.locator("[data-compact-project-rail]").getByRole("button", { name, exact: true }),
      ).toHaveCount(0);
    }
    await expect(page.locator("[data-workspace-navigation]")).toHaveCount(0);
    const titleFrame = header.locator("[data-pane-header-heading]");
    const workspacePane = page.locator('[data-side-pane="workspace"]');
    const resize = page.getByRole("separator", { name: "Resize sidebar", exact: true });
    const newSession = header.getByRole("button", { name: "New session", exact: true });
    if (project) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await resize.press("Enter");
      await expect(newSession).toBeVisible({ timeout: 5_000 });
      // The label folds into a 1px clipped slot; its text node stays for assistive technology.
      await expect
        .poll(() =>
          newSession
            .getByText("New session", { exact: true })
            .locator("xpath=..")
            .evaluate((slot) => slot.getBoundingClientRect().width),
        )
        .toBeLessThanOrEqual(1);
      await newSession.press("Enter");
      await expect(page.getByLabel("Selected action")).toHaveText("New session");
      const moreActions = header.getByRole("button", { name: "More actions", exact: true });
      if (await moreActions.isVisible()) {
        await moreActions.click();
        await page.getByRole("button", { name: "Search sessions", exact: true }).click();
      } else {
        await header.getByRole("button", { name: "Search sessions", exact: true }).click();
      }
      const search = header.getByRole("combobox", { name: /^Search sessions/ });
      await expect(search).toBeFocused();
      await expect(newSession).toBeInViewport();
      const actionBounds = (await newSession.boundingBox())!;
      const headerBounds = (await header.boundingBox())!;
      expect(actionBounds.x + actionBounds.width).toBeLessThanOrEqual(
        headerBounds.x + headerBounds.width,
      );
      await search.press("Escape");
    }
    for (const pane of ["default", "wide"]) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await resize.press("Enter");
      if (pane === "wide") {
        for (let step = 0; step < 5; step++) await resize.press("Shift+ArrowRight");
      }
      await resize.blur();
      for (const theme of ["dark", "light"]) {
        await page.evaluate(
          (light) => document.documentElement.classList.toggle("theme-light", light),
          theme === "light",
        );
        for (const width of [1280, 800]) {
          await page.setViewportSize({ width, height: 800 });
          await expect(title).toBeVisible();
          const titleStyle = await title.evaluate((element) => ({
            weight: Number(getComputedStyle(element).fontWeight),
            size: parseFloat(getComputedStyle(element).fontSize),
          }));
          if (!project) {
            expect(titleStyle.weight).toBeGreaterThanOrEqual(500);
            expect(titleStyle.size).toBe(14);
          }
          await page.screenshot({
            path: testInfo.outputPath(
              `header-${project ? "project" : "last-sessions"}-${theme}-${width}-${pane}.png`,
            ),
          });
          await header.screenshot({
            path: testInfo.outputPath(
              `header-detail-${project ? "project" : "last-sessions"}-${theme}-${width}-${pane}.png`,
            ),
          });
          const frame = (await titleFrame.boundingBox())!;
          const paneWidth = await workspacePane.evaluate((element) => {
            const style = getComputedStyle(element);
            return (
              element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
            );
          });
          const constrained = paneWidth < 280;
          // A narrow pane keeps one header row: the location sits beside the tools, not above them.
          if (constrained) {
            const tool = (await header
              .getByRole("button", { name: "More actions", exact: true })
              .boundingBox())!;
            const headerBox = (await header.boundingBox())!;
            expect(headerBox.height).toBeLessThan(tool.height * 2);
            expect(frame.y).toBeLessThan(tool.y + tool.height);
            expect(tool.y).toBeLessThan(frame.y + frame.height);
          }
          let previousRight = constrained ? (await header.boundingBox())!.x : frame.x + frame.width;
          // Measure the element that clips the title: an inline text span inside a truncating
          // heading always reports its full text width, even while the heading shows "…".
          const shownWidth = await title.evaluate(
            (element) =>
              (element.closest("[data-truncate]") ?? element).getBoundingClientRect().width,
          );
          expect(shownWidth).toBeLessThanOrEqual(frame.width);
          // The shared workspace-pane breakpoint (280px) folds the session tools into "More actions".
          const sessionTools = paneWidth < 280 ? "More actions" : "Search sessions";
          const toolsControl = header.getByRole("button", { name: sessionTools, exact: true });
          await expect(toolsControl).toBeInViewport();
          const toolsBounds = (await toolsControl.boundingBox())!;
          expect(toolsBounds.x, `${sessionTools} must follow the title`).toBeGreaterThanOrEqual(
            previousRight,
          );
          previousRight = toolsBounds.x + toolsBounds.width;
          if (project) {
            const picker = header.getByRole("button", { name: "Switch worktree", exact: true });
            const pickerBounds = (await picker.boundingBox())!;
            const lastChild = (await picker.locator(":scope > :last-child").boundingBox())!;
            expect(lastChild.x + lastChild.width).toBeLessThanOrEqual(
              Math.min(pickerBounds.x + pickerBounds.width, toolsBounds.x) + 0.5,
            );
            const label = newSession.getByText("New session", { exact: true });
            // The workspace header's own breakpoint: at 26rem or less the label folds to its icon.
            const showLabel = paneWidth > 26 * 16;
            if (showLabel) await expect(label).toBeVisible();
            else
              await expect
                .poll(() =>
                  label.locator("xpath=..").evaluate((slot) => slot.getBoundingClientRect().width),
                )
                .toBeLessThanOrEqual(1);
            const button = (await newSession.boundingBox())!;
            const headerBox = (await header.boundingBox())!;
            expect(button.x).toBeGreaterThanOrEqual(previousRight);
            expect(headerBox.x + headerBox.width - button.x - button.width).toBeLessThan(12);
            if (!showLabel) {
              const controls = header
                .getByRole("button")
                .and(
                  header.locator(
                    "[data-pane-header-body] button, [data-usage-guide='new-session']",
                  ),
                );
              const gaps = await controls.evaluateAll((elements) =>
                elements.slice(1).map((element, index) => {
                  const previous = elements[index].getBoundingClientRect();
                  return element.getBoundingClientRect().left - previous.right;
                }),
              );
              for (const gap of gaps) {
                expect(gap).toBeGreaterThanOrEqual(0);
                expect(gap).toBeLessThanOrEqual(1);
              }
            }
          }
          const paneBounds = (await workspacePane.boundingBox())!;
          for (const control of await header.getByRole("button").all()) {
            const bounds = (await control.boundingBox())!;
            expect(
              bounds.x + bounds.width,
              `${await control.getAttribute("aria-label")} must remain inside the workspace pane`,
            ).toBeLessThanOrEqual(paneBounds.x + paneBounds.width + 0.5);
          }
        }
      }
    }
  }
});

test("navigation chrome and session rows grow with comfortable and touch density", async ({
  page,
}) => {
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto("/tests/browser/app-shell/compact-navigation.html", {
    waitUntil: "domcontentloaded",
  });
  const sidebar = page.locator("aside").first();
  const panel = page.locator("[data-session-list-panel]").first();
  await expect(panel).toBeVisible({ timeout: 90_000 });
  const rows = sidebar.locator("[data-session-card]");
  await expect(rows.first()).toBeVisible();
  const minimum = { compact: 28, comfortable: 32, touch: 44 } as const;
  let previous = 0;
  for (const density of ["compact", "comfortable", "touch"] as const) {
    await page.evaluate((value) => {
      document.documentElement.dataset.controlDensity = value;
    }, density);
    const report = await sidebar.evaluate((root, floor) => {
      const containers = [
        ...root.querySelectorAll<HTMLElement>(
          "[data-session-list-panel], [data-tauri-drag-region]",
        ),
      ];
      const escaped: string[] = [];
      for (const container of containers) {
        const box = container.getBoundingClientRect();
        if (box.height === 0) continue;
        for (const control of container.querySelectorAll<HTMLElement>("button, input")) {
          // Session rows live in the scrolling list: the last ones may sit below the fold.
          if (control.closest("[data-session-card]")) continue;
          const rect = control.getBoundingClientRect();
          if (rect.height === 0 || rect.width === 0) continue;
          if (rect.top < box.top - 1 || rect.bottom > box.bottom + 1)
            escaped.push(
              `${control.getAttribute("aria-label") ?? control.textContent?.trim().slice(0, 24)}: ${Math.round(rect.height)}px in ${Math.round(box.height)}px`,
            );
        }
      }
      return {
        escaped,
        floor,
        // The list panel fills what the chrome leaves, so the chrome above it carries the growth.
        chrome:
          root.querySelector("[data-session-list-panel]")!.getBoundingClientRect().top -
          root.getBoundingClientRect().top,
        panel: root.querySelector("[data-session-list-panel]")!.getBoundingClientRect().height,
      };
    }, minimum[density]);
    expect(report.escaped, `${density} controls must stay inside their chrome rows`).toEqual([]);
    expect(report.panel).toBeGreaterThanOrEqual(minimum[density] - 0.5);
    expect(report.chrome).toBeGreaterThanOrEqual(previous);
    previous = report.chrome;
    for (const height of await rows.evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().height),
    ))
      expect(height, `${density} session row`).toBeGreaterThanOrEqual(minimum[density] - 0.5);
  }
});

test("session rows mark discussions that hold unsent composer text", async ({ page }, testInfo) => {
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto("/tests/browser/app-shell/compact-navigation.html?draft=1", {
    waitUntil: "domcontentloaded",
  });
  const sidebar = page.locator("aside").first();
  await expect(page.locator("[data-session-list-panel]").first()).toBeVisible({
    timeout: 90_000,
  });
  const rows = sidebar.locator("[data-session-card]");
  await expect(rows.filter({ hasText: "Product discussion 8" })).toContainText("Draft");
  await expect(rows.filter({ hasText: "Product discussion 9" })).not.toContainText("Draft");
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await sidebar.screenshot({ path: testInfo.outputPath(`session-draft-row-${theme}.png`) });
  }
});

test("compact Git navigation keeps files above the draft and all switches reachable", async ({
  page,
}) => {
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(
    "/tests/browser/app-shell/compact-navigation.html?railPolish&gitCompact&pickerWidth&pickerBranch=ai-features&pickerPane=244",
  );
  const sidebar = page.locator('aside[data-side-pane="workspace"]');
  const changes = sidebar.getByRole("tab", { name: /^Changes/ });
  await changes.click();
  const file = sidebar.getByText("Tabs.tsx", { exact: true }).first();
  await expect(file).toBeVisible();
  const repositories = sidebar.locator("[data-repository-list]");
  await expect(repositories.locator("[data-repository-switch]")).toHaveCount(4);
  await file.click();
  await expect(page.locator("output[aria-label='Selected action']")).toContainText(
    "diff /fixture/",
  );
  await page.mouse.move(700, 500);
  for (const viewport of [1280, 800]) {
    await page.setViewportSize({ width: viewport, height: 800 });
    for (const theme of ["dark", "light"]) {
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      for (const width of [244, 180, 320]) {
        await sidebar.evaluate(
          (pane, value) => pane.style.setProperty("inline-size", value + "px", "important"),
          width,
        );
        await sidebar.screenshot({
          path: `temp/verification/git-compact/panel-${theme}-${viewport}-${width}.png`,
        });
        expect((await file.boundingBox())!.y).toBeLessThan(
          (await sidebar.locator("textarea").first().boundingBox())!.y,
        );
        await expect(sidebar.getByRole("button", { name: "Switch worktree" })).toBeVisible();
        await expect(sidebar.getByRole("button", { name: /^Switch project/ })).toBeVisible();
        await expect(sidebar.getByRole("button", { name: "Branch ai-features" })).toBeVisible();
        await expect(sidebar.locator('[data-section="graph"]')).toBeAttached();
        await expect(sidebar.getByRole("button", { name: /View as (Tree|List)/ })).toHaveCount(1);
        await expect(sidebar.locator("[data-git-summary]")).toHaveCount(0);
        await expect(sidebar.getByRole("button", { name: "Filter changed files" })).toHaveCount(1);
      }
    }
  }
  await sidebar.evaluate((pane) => pane.style.setProperty("inline-size", "244px", "important"));
  await page.evaluate(() => document.documentElement.classList.remove("theme-light"));
  for (const name of [/^Switch project/, "Switch worktree", "Branch ai-features"]) {
    const trigger = sidebar.getByRole("button", { name });
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
  }
  await sidebar.getByRole("button", { name: "Branch actions" }).click();
  await expect(page.getByText("Refresh source control", { exact: true })).toBeVisible();
  await expect(page.getByText("Manage worktrees…", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(repositories).toContainText("api/dto");
  await expect(repositories).toContainText("web/dto");
  await repositories.screenshot({
    path: "temp/verification/git-compact/repositories-dark-800-244.png",
  });
  await repositories.getByText("core-pack", { exact: true }).click();
  await expect(sidebar.getByText("Button.tsx", { exact: true })).toBeVisible();
  await sidebar.getByRole("tab", { name: /^Explorer/ }).click();
  await sidebar.getByRole("tab", { name: /^Sessions/ }).click();
  await changes.click();
  await expect(sidebar.getByText("Button.tsx", { exact: true })).toBeVisible();
});

test("Changes hides the full caption when it would overlap its icon or counts", async ({
  page,
}, testInfo) => {
  await installNavigationFixture(page);
  await page.goto("/tests/browser/app-shell/compact-navigation.html?railPolish");
  const sidebar = page.locator('aside[data-side-pane="workspace"]');
  const changes = sidebar.getByRole("tab", { name: /^Changes,/ });
  const label = changes.locator(".workspace-tab-label");
  const labelSlot = changes.locator(".workspace-tab-content");
  const icon = changes.locator(".workspace-tab-icon");
  const stats = changes.locator(".workspace-tab-stats");
  const count = changes.locator("[data-workspace-tab-file-count]");
  await expect(count).toHaveText("3");

  await sidebar.evaluate((pane) => pane.style.setProperty("inline-size", "730px", "important"));
  // Exercise an unbreakable translated caption alongside the same live tab contents.
  await label.evaluate((caption) => {
    caption.textContent = "Working tree changes";
  });
  const setTabWidth = (width: number) =>
    changes.evaluate((tab, value) => {
      tab.parentElement!.style.flex = `0 0 ${value}px`;
    }, width);
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 800 });
      await setTabWidth(320);
      expect((await label.boundingBox())!.x).toBeGreaterThan(
        (await icon.boundingBox())!.x + (await icon.boundingBox())!.width,
      );
      expect((await label.boundingBox())!.y).toBeLessThan(
        (await labelSlot.boundingBox())!.y + (await labelSlot.boundingBox())!.height,
      );
      await sidebar.screenshot({ path: testInfo.outputPath(`changes-wide-${theme}-${width}.png`) });
      await setTabWidth(190);
      // The caption is dropped whole (never clipped) once it would crowd the icon or counts.
      await expect(label).toBeHidden();
      await expect(icon).toBeVisible();
      await expect(stats).toBeVisible();
      await expect(count).toBeVisible();
      await sidebar.screenshot({
        path: testInfo.outputPath(`changes-narrow-${theme}-${width}.png`),
      });
    }
  }
});

test("rail polish aligns sections and swaps row actions without losing identity", async ({
  page,
}, testInfo) => {
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    "/tests/browser/app-shell/compact-navigation.html?expandedRail&railPolish&badgeCount=8",
    {
      waitUntil: "domcontentloaded",
    },
  );
  const project = page.locator('[data-project-path="/fixture/service"]');
  await expect(project).toBeVisible({ timeout: 90_000 });
  const crewStart = page.getByRole("button", { name: "New work with Product Team", exact: true });
  await expect(crewStart).toBeVisible();
  const crewOptions = page.getByRole("button", { name: "Product Team options", exact: true });
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.mouse.move(width - 20, 900);
      const headings = page.locator("[data-section-label][data-compact-rail]");
      const positions: number[] = [];
      for (const label of ["Activity", "Pinned", "Projects", "All sessions", "Crews"]) {
        const heading = headings.filter({ has: page.getByText(label, { exact: true }) }).first();
        await expect(heading).toBeVisible();
        const mark = heading.locator("[data-rail-section-mark]").first();
        await expect(mark).toBeVisible();
        const text = heading.getByText(label, { exact: true });
        positions.push((await text.boundingBox())!.x);
      }
      expect(Math.max(...positions) - Math.min(...positions)).toBeLessThanOrEqual(1);
      await expect(project).toHaveCSS("padding-inline-start", "8px");
      const primary = project.locator("[data-project-primary]");
      await expect(primary).toHaveCSS("padding-inline-start", "4px");
      await expect(primary).toHaveCSS("padding-inline-end", "0px");
      const groupIcon = page
        .locator('[data-project-group="product"] > [data-group-row] button[data-button-size="xs"]')
        .first();
      await expect(groupIcon).toHaveCSS("width", "24px");
      const narrowRail = await page.addStyleTag({
        content: '[data-side-pane="rail"] { width: 128px !important; }',
      });
      await expect(project).toHaveCSS("padding-inline-start", "0px");
      await expect(primary).toHaveCSS("padding-inline-start", "0px");
      await expect(primary).toHaveCSS("padding-inline-end", "0px");
      await narrowRail.evaluate((style) => style.remove());
      await expect(project).toHaveCSS("padding-inline-start", "8px");
      const stats = project.locator("[data-project-git]");
      const options = project.locator("[data-project-options]");
      const pin = project.locator("[data-project-pin]");
      const avatar = project.locator(".project-card-logo");
      await expect(stats).toHaveCSS("opacity", "1");
      await expect(options).toHaveCSS("opacity", "0");
      const avatarBounds = (await avatar.boundingBox())!;
      const pinBounds = (await pin.boundingBox())!;
      expect(
        Math.abs(avatarBounds.x + avatarBounds.width / 2 - pinBounds.x - pinBounds.width / 2),
      ).toBeLessThanOrEqual(1);
      const rowBounds = (await project.boundingBox())!;
      const statsBounds = (await stats.boundingBox())!;
      expect(rowBounds.x + rowBounds.width - statsBounds.x - statsBounds.width).toBeLessThanOrEqual(
        10,
      );
      await page.screenshot({ path: testInfo.outputPath(`rail-rest-${theme}-${width}.png`) });
      const restingGround = await project.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      );
      await project.hover();
      // Shared ActionHost paints hover above the resting ground, including custom project colours.
      await expect(project).toHaveCSS("background-color", restingGround);
      const hoverLayer = await project.evaluate(
        (element) => getComputedStyle(element).backgroundImage,
      );
      expect(hoverLayer).not.toBe("none");
      await project.evaluate((element) => element.setAttribute("data-dragging", ""));
      await page.mouse.move(width - 20, 900);
      await expect(project).toHaveCSS("background-image", hoverLayer);
      await project.evaluate((element) => element.removeAttribute("data-dragging"));
      await project.hover();
      await expect(stats).toHaveCSS("opacity", "0");
      await expect(options).toHaveCSS("opacity", "1");
      await expect(pin).toHaveCSS("opacity", "1");
      await expect(avatar).toHaveCSS("opacity", "0");
      await page.screenshot({ path: testInfo.outputPath(`rail-hover-${theme}-${width}.png`) });
      await crewStart.hover();
      await expect(crewOptions).toHaveCSS("opacity", "1");
      expect((await crewOptions.boundingBox())!.x).toBeLessThan((await crewStart.boundingBox())!.x);
      await page.screenshot({ path: testInfo.outputPath(`crew-hover-${theme}-${width}.png`) });
      const workspace = page.locator('[data-project-group="workspace"]');
      const warning = workspace.locator('[aria-label^="Linked workspace file problem:"]');
      await expect(warning).toBeVisible();
      await warning.hover();
      const workspaceRow = workspace.locator("[data-group-row]");
      const workspaceBounds = (await workspaceRow.boundingBox())!;
      const workspaceName = (await workspaceRow.locator("[data-action-primary]").boundingBox())!;
      expect(workspaceName.width).toBeGreaterThanOrEqual(40);
      for (const control of await workspaceRow.getByRole("button").all()) {
        if (!(await control.isVisible())) continue;
        const bounds = (await control.boundingBox())!;
        expect(bounds.x).toBeGreaterThanOrEqual(workspaceBounds.x - 1);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(
          workspaceBounds.x + workspaceBounds.width + 1,
        );
      }
      await expect(
        page.getByRole("tooltip").filter({ hasText: "Workspace file not found" }),
      ).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`workspace-warning-${theme}-${width}.png`),
      });
      const workspaceToggle = workspace.locator("[data-group-row] > button[aria-expanded]");
      await workspaceToggle.click();
      await expect(workspaceToggle).toHaveAttribute("aria-expanded", "false");
      await expect(warning).toBeVisible();
      await page.mouse.move(width - 20, 900);
      await page.screenshot({
        path: testInfo.outputPath(`workspace-collapsed-${theme}-${width}.png`),
      });
      await workspaceToggle.click();
      await expect(workspaceToggle).toHaveAttribute("aria-expanded", "true");
      const lastSection = headings
        .filter({ has: page.getByText("All sessions", { exact: true }) })
        .first()
        .locator("..");
      const rows = lastSection.getByRole("listitem");
      expect(await rows.count()).toBeGreaterThan(0);
      for (const row of await rows.all()) {
        await page.mouse.move(width - 20, 900);
        await page.keyboard.press("Escape");
        await row.hover();
        await expect(row.getByRole("button")).toHaveCount(1);
        await expect(row.locator("[data-action-reveal]")).toHaveCount(0);
      }
      await page.mouse.move(width - 20, 900);
      await page.keyboard.press("Escape");
      const ordinaryGroup = page.locator('[data-project-group="product"] > [data-group-row]');
      await ordinaryGroup.hover();
      const groupOptions = ordinaryGroup.getByRole("button", {
        name: "Product team group options",
        exact: true,
      });
      const triggerBounds = (await groupOptions.boundingBox())!;
      await groupOptions.click();
      await expect(page.getByRole("menuitem", { name: "Lock group", exact: true })).toBeVisible();
      await page.getByRole("menuitem", { name: "Source Control", exact: true }).click();
      const overview = page.getByRole("dialog", { name: "Product team git overview", exact: true });
      await expect(overview).toBeVisible();
      const overviewBounds = (await overview.boundingBox())!;
      expect(overviewBounds.x).toBeGreaterThanOrEqual(triggerBounds.x);
      expect(overviewBounds.x + overviewBounds.width).toBeLessThanOrEqual(width);
      expect(overviewBounds.y).toBeGreaterThanOrEqual(0);
      expect(overviewBounds.y).toBeLessThanOrEqual(triggerBounds.y + triggerBounds.height + 8);
      expect(overviewBounds.y + overviewBounds.height).toBeGreaterThanOrEqual(triggerBounds.y - 8);
      await page.screenshot({
        path: testInfo.outputPath(`group-menu-overview-${theme}-${width}.png`),
      });
      await page.keyboard.press("Escape");
    }
  }
});

test("rail attention counts failed results, approvals and retries per state", async ({
  page,
}, testInfo) => {
  await installNavigationFixture(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const attention of ["failed", "warning", "multiple"]) {
    await page.goto(
      `/tests/browser/app-shell/compact-navigation.html?expandedRail&railPolish&attention=${attention}&badgeCount=8`,
      { waitUntil: "domcontentloaded" },
    );
    const heading = page
      .locator("[data-rail-section-header]")
      .filter({ has: page.getByText("Activity", { exact: true }) })
      .first();
    await expect(heading).toBeVisible();
    const toggle = heading.getByRole("button", { name: "Activity", exact: false }).first();
    // The section starts collapsed; collapse it only when it is open.
    if ((await toggle.getAttribute("aria-expanded")) === "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    // Each state has its own count: failed is danger, input requests and retries are warnings.
    const danger = heading.locator('[data-tone="danger"]');
    if (attention === "warning") await expect(danger).toHaveCount(0);
    else await expect(danger).toHaveText("1");
    const warning = heading.locator('[data-tone="warning"]');
    if (attention === "failed") await expect(warning).toHaveCount(0);
    else await expect(warning).toHaveText(attention === "multiple" ? ["1", "1"] : ["1"]);
    await expect(heading).not.toContainText("needs attention");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const rows = page.locator("[data-live-agents-list]:visible");
    await expect(rows.getByText("Review interrupted work")).toBeVisible();
    if (attention === "multiple") {
      await expect(rows.getByText("Approve next step")).toBeVisible();
      await expect(rows.getByText("Retry interrupted connection")).toBeVisible();
    }
    for (const theme of ["dark", "light"]) {
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      for (const width of [1280, 800]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.mouse.move(width - 20, 900);
        await page.screenshot({
          path: testInfo.outputPath(`attention-${attention}-${theme}-${width}.png`),
        });
      }
    }
  }
});

for (const [theme, width] of [
  ["light", 800],
  ["dark", 1280],
] as const) {
  test(`shared shell interaction slots settings ${theme} ${width}`, async ({
    page,
    browserName,
  }) => {
    await installNavigationFixture(page);
    await page.setViewportSize({ width, height: 1400 });
    await page.goto("/tests/browser/app-shell/compact-navigation.html?controlLayout");
    await page.evaluate(
      (value) => document.documentElement.classList.toggle("theme-light", value === "light"),
      theme,
    );
    await page.mouse.move(width - 5, 1390);
    const swap = page.locator('[data-layout-case="swap"]');
    const main = swap.getByRole("button", { name: "Swap main", exact: true });
    const rest = swap.getByRole("button", { name: "Rest child", exact: true });
    const active = swap.getByRole("button", { name: "Active child", exact: true });
    await expect(rest).toBeVisible();
    await expect(active.locator("..")).toHaveCSS("max-inline-size", "0px");
    await expect(active.locator("..")).toHaveCSS("pointer-events", "none");
    await main.focus();
    await expect(rest).toBeHidden();
    await expect(active).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(active).toBeFocused();
    await expect(swap.getByText("Status preserved", { exact: true })).toHaveCSS(
      "clip-path",
      "inset(50%)",
    );
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await swap.evaluate((node) => node.setAttribute("data-action-open", "true"));
    await expect(active).toBeVisible();
    await swap.evaluate((node) => node.removeAttribute("data-action-open"));
    await expect(rest).toBeVisible();
    const settings = page.locator('[data-layout-case="settings"]');
    const save = settings.getByRole("button", { name: "Settings save", exact: true });
    const fill = await save.evaluate((node) => getComputedStyle(node).backgroundColor);
    await settings.hover();
    await expect(save).toHaveCSS("background-color", fill);
    await expect(page.locator('[data-layout-case="settings-peer"]')).toHaveCSS(
      "border-block-start-width",
      "1px",
    );
    const draft = settings.getByRole("textbox", { name: "Fixture draft", exact: true });
    await draft.fill("Unsaved draft");
    await draft.focus();
    await page.mouse.move(width - 5, 1390);
    const hovered = await settings.evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(hovered).not.toBe("rgba(0, 0, 0, 0)");
    await expect(settings).toHaveCSS("background-image", "none");
    await expect(draft).toHaveValue("Unsaved draft");
    const touch = page.locator('[data-layout-case="touch"]');
    await expect(touch).toHaveCSS("width", "24px");
    if (browserName === "chromium") {
      const client = await page.context().newCDPSession(page);
      await client.send("Emulation.setTouchEmulationEnabled", {
        enabled: true,
        maxTouchPoints: 1,
      });
      await expect
        .poll(() => page.evaluate(() => matchMedia("(pointer: coarse)").matches))
        .toBe(true);
      await expect(touch).toHaveCSS("min-width", "32px");
      await expect(touch).toHaveCSS("min-height", "32px");
      await client.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await client.detach();
    }
  });

  test(`nested session folder drag ${theme} ${width}`, async ({ page }) => {
    await installNavigationFixture(page);
    await page.addInitScript(() =>
      localStorage.setItem(
        "bycoda.sessionFolders",
        JSON.stringify({
          "/fixture/bycoda": [
            { id: "outer", name: "Outer folder", sessionIds: ["discussion-0"], collapsed: false },
            {
              id: "inner",
              name: "Inner folder",
              parentId: "outer",
              sessionIds: ["discussion-1"],
              collapsed: false,
            },
          ],
        }),
      ),
    );
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/app-shell/compact-navigation.html");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const outer = page.locator('[data-session-folder="outer"]');
    const inner = page.locator('[data-session-folder="inner"]');
    await expect(inner).toBeVisible();
    await expect(inner).toHaveCSS("padding-inline-start", "22px");
    const handle = outer.locator("[data-folder-row]");
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 8);
    await expect(outer).toHaveAttribute("data-folder-dragging", "true");
    await expect(outer).toHaveAttribute("data-dragging", "true");
    await expect(outer).toHaveCSS("opacity", "0.4");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(outer).not.toHaveAttribute("data-folder-dragging");
    await expect(outer).not.toHaveAttribute("data-dragging");
    await expect(outer).toHaveCSS("opacity", "1");
  });
}

for (const platform of ["MacIntel", "Win32"]) {
  test(`title bar leads the window in one control order on ${platform}`, async ({
    page,
  }, testInfo) => {
    await installNavigationFixture(page);
    await page.addInitScript((value) => {
      Object.defineProperty(navigator, "platform", { get: () => value });
    }, platform);
    const mac = platform === "MacIntel";
    const lead = page.locator("[data-title-lead]");
    const toggle = lead.getByRole("button", { name: /^(Collapse to rail|Hide panel)$/ });
    const brand = lead.locator("[data-title-brand]");
    const wordmark = lead.locator(".bycoda-title-wordmark");
    const back = lead.locator('button[aria-label^="Back"]');
    const forward = lead.locator('button[aria-label^="Forward"]');
    const search = lead.locator("[data-title-search]");
    const edges = async (locator: typeof lead) => {
      const box = (await locator.boundingBox())!;
      return { left: box.x, right: box.x + box.width, bottom: box.y + box.height };
    };
    const open = async (expanded: boolean, theme: string) => {
      await page.goto(
        `/tests/browser/app-shell/compact-navigation.html?railPolish&titleBar${expanded ? "&expandedRail" : ""}`,
      );
      // The brand artwork follows the scheme event the appearance settings send, not the class.
      await page.evaluate((light) => {
        document.documentElement.classList.toggle("theme-light", light);
        window.dispatchEvent(
          new CustomEvent("bycoda:schemechange", { detail: light ? "light" : "dark" }),
        );
      }, theme === "light");
      await expect(lead).toBeVisible();
    };

    for (const theme of ["dark", "light"]) {
      for (const width of [1280, 800]) {
        await page.setViewportSize({ width, height: 800 });
        const brandLeft: number[] = [];
        for (const expanded of [true, false]) {
          await open(expanded, theme);
          // The traffic lights get their space on macOS; elsewhere the bar starts at the edge.
          await expect(lead.locator("[data-window-chrome-inset]")).toHaveCount(mac ? 1 : 0);
          await expect(toggle).toHaveAccessibleName(expanded ? "Collapse to rail" : "Hide panel");
          await expect(toggle).not.toHaveAttribute("aria-pressed");
          // The wordmark belongs to the expanded rail; a collapsed rail leaves the mark alone.
          await expect(wordmark).toHaveCount(expanded ? 1 : 0);
          if (expanded) await expect(wordmark).toBeVisible();
          if (mac) await expect(brand).not.toHaveRole("button");
          else await expect(brand).toHaveAttribute("aria-label", /^Application menu/);
          // The field keeps its label while the bar has room; below that only the icon stays.
          const searchLabel = search.locator("[data-title-search-label]");
          if (width >= 960) await expect(searchLabel).toBeVisible();
          else await expect(searchLabel).toBeHidden();

          // One order, nothing overlapping, and the tabs start after the last control.
          const order = [brand, toggle, back, forward, search];
          let previous = mac ? 78 : 0;
          for (const control of order) {
            const box = await edges(control);
            expect(box.left).toBeGreaterThanOrEqual(previous - 0.5);
            previous = box.right;
          }
          const tabs = await edges(page.locator("[data-title-tab-strip]"));
          expect(tabs.left).toBeGreaterThanOrEqual(previous - 0.5);
          expect(tabs.right).toBeLessThanOrEqual(width + 0.5);

          // Rail and workspace header start under the bar and repeat none of its controls.
          const bar = await edges(page.locator("header.bycoda-titlebar"));
          const header = page.locator("[data-workspace-header]");
          expect((await header.boundingBox())!.y).toBeGreaterThanOrEqual(bar.bottom - 0.5);
          for (const name of ["Back", "Forward", "Toggle sidebar", "Search"]) {
            await expect(
              page.locator(`aside button[aria-label="${name}"], nav button[aria-label="${name}"]`),
            ).toHaveCount(0);
          }
          brandLeft.push((await edges(brand)).left);
          await page.screenshot({
            path: testInfo.outputPath(
              `title-bar-${mac ? "macos" : "windows"}-${expanded ? "expanded" : "collapsed"}-${theme}-${width}.png`,
            ),
            clip: { x: 0, y: 0, width, height: 220 },
          });
        }
        expect(brandLeft[1]).toBe(brandLeft[0]);
      }
    }
  });
}
