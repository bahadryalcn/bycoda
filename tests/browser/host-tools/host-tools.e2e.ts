import { test, expect, type Page, type Locator } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";
const fixture = "/tests/browser/host-tools/host-tools.html";
const captures = "temp/verification/2026-10-12-tools-usability/browser";
/** Container width (px) from which the tool tab strip replaces the narrow selector (48rem). */
const NARROW_TOOLS_WIDTH = 768;

// Dark carries the glass and media fallbacks, light the opaque path: both stay.
for (const { theme: scheme, width } of themeByWidth([1280, 800], "dark")) {
  test(`workspace translucency preserves accessibility and pane ownership: ${scheme} ${width}`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${fixture}?theme=${scheme}`);
    await expect(page.locator(".host-tools")).toBeVisible();
    // Model the real app shell around the isolated tool consumer. This tests
    // renderer compositing and fallbacks, not native window effect support.
    await page.evaluate(() => {
      const root = document.getElementById("root")!;
      root.classList.add("app-canvas");
      const main = document.createElement("main");
      main.className = "body-glass";
      main.style.cssText = "height:100%;display:flex;flex-direction:column";
      main.append(...root.childNodes);
      root.append(main);
      document.documentElement.classList.add("has-native-glass", "glass-body");
      document.documentElement.style.setProperty("--main-opacity", "0.42");
    });
    const alpha = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((node) => {
          const canvas = document.createElement("canvas").getContext("2d")!;
          canvas.fillStyle = getComputedStyle(node).backgroundColor;
          canvas.fillRect(0, 0, 1, 1);
          return canvas.getImageData(0, 0, 1, 1).data[3] / 255;
        });
    await expect.poll(() => alpha(".app-canvas")).toBe(scheme === "dark" ? 0 : 1);
    await expect.poll(() => alpha(".host-tools")).toBe(scheme === "dark" ? 0 : 1);
    expect(await alpha(".body-glass")).toBeCloseTo(scheme === "dark" ? 0.42 : 1, 2);
    if (scheme === "dark") {
      await page.evaluate(() => document.documentElement.classList.remove("glass-body"));
      expect(await alpha(".host-tools")).toBe(1);
      await page.evaluate(() => document.documentElement.classList.add("glass-body"));
      const cdp = await context.newCDPSession(page);
      try {
        for (const media of ["prefers-reduced-transparency", "forced-colors"]) {
          await cdp.send("Emulation.setEmulatedMedia", {
            features: [{ name: media, value: media === "forced-colors" ? "active" : "reduce" }],
          });
          await expect.poll(() => alpha(".app-canvas")).toBe(1);
          expect(await alpha(".body-glass")).toBe(1);
          expect(await alpha(".host-tools")).toBe(1);
        }
      } finally {
        await cdp.send("Emulation.setEmulatedMedia", { features: [] });
        await cdp.detach();
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
  });
}

async function selectTool(page: Page, name: string, scope: Page | Locator = page) {
  await expect(scope.locator(".host-tools-topbar")).toBeVisible();
  const tab = scope.getByRole("tab", { name, exact: true });
  if (await tab.isVisible()) {
    await tab.click();
    return;
  }
  const menu = scope.getByRole("button", {
    name: /^(Conversation tool selection|Konuşma aracı seçimi)$/,
  });
  if (await menu.isVisible()) {
    await menu.click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
    return;
  }
  await scope.locator(".host-tools-compact-selector").getByRole("button").click();
  await page.getByRole("option", { name, exact: true }).click();
}

for (const { theme, width } of themeByWidth([800, 1280]))
  test(`detached tools surfaces ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/tests/browser/host-tools/host-tools.html?theme=${theme}`);
    await selectTool(page, "Logs");
    await page.getByRole("button", { name: "Panel placement", exact: true }).click();
    await page.getByRole("menuitem", { name: "Move Logs to layout", exact: true }).click();
    const toolbar = page.locator(
      ".tools-workspace-pane:has(.host-tools) > .tools-workspace-toolbar",
    );
    await expect(toolbar).toBeVisible();
    const colors = await toolbar.evaluate((node) => {
      const probe = document.createElement("span");
      probe.style.background = "var(--ui-workspace-panel)";
      node.appendChild(probe);
      const expected = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, expected, border: style.borderBottomWidth };
    });
    expect(colors.background).toBe(colors.expected);
    expect(colors.border).toBe("0px");
    await page.screenshot({
      animations: "disabled",
      path: `temp/verification/feature-controls/tools-toolbar-${theme}-${width}.png`,
    });
    await page.goto(`/tests/browser/host-tools/host-tools.html?detached=1&theme=${theme}`);
    const window = page.locator(".host-tools-window");
    await expect(window).toBeVisible();
    const windowColors = await window.evaluate((node) => {
      const probe = document.createElement("span");
      probe.style.background = "var(--ui-workspace-canvas)";
      node.appendChild(probe);
      const expected = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { actual: getComputedStyle(node).backgroundColor, expected };
    });
    expect(windowColors.actual).toBe(windowColors.expected);
    await page.screenshot({
      animations: "disabled",
      path: `temp/verification/feature-controls/tools-window-${theme}-${width}.png`,
    });
  });

for (const { theme, width } of themeByWidth([800, 1280]))
  test(`host browser chrome and recents surfaces ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.addInitScript(() =>
      localStorage.setItem(
        "bycoda.hostBrowser.recentUrls",
        JSON.stringify(["https://example.com/one", "https://example.com/two"]),
      ),
    );
    await page.goto(`/tests/browser/host-tools/host-tools.html?theme=${theme}`);
    await selectTool(page, "bycoda browser");
    const bar = page.locator(".host-browser-bar");
    const rows = page.locator(".host-browser-recents li");
    await expect(bar).toBeVisible();
    await expect(page.locator(".host-browser-stage")).toHaveCSS("border-radius", "0px");
    await expect(rows).toHaveCount(2);
    const values = await bar.evaluate((node) => {
      const probe = document.createElement("span");
      probe.style.background = "var(--ui-workspace-panel)";
      probe.style.borderBottom = "1px solid var(--ui-pane-border)";
      node.appendChild(probe);
      const expected = getComputedStyle(probe);
      const s = getComputedStyle(node);
      const result = {
        background: s.backgroundColor,
        expectedBackground: expected.backgroundColor,
        width: s.borderBottomWidth,
        border: s.borderBottomColor,
        expectedBorder: expected.borderBottomColor,
      };
      probe.remove();
      return result;
    });
    expect(values.background).toBe(values.expectedBackground);
    expect(values.width).toBe("1px");
    expect(values.border).toBe(values.expectedBorder);
    await expect(rows.nth(0)).toHaveCSS("border-top-width", "0px");
    await expect(rows.nth(1)).toHaveCSS("border-top-width", "1px");
    await page.screenshot({
      animations: "disabled",
      path: `temp/verification/feature-controls/host-browser-chrome-${theme}-${width}.png`,
    });
  });
for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`host browser viewport menu presets ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.goto(`${fixture}?theme=${theme}`);
    await selectTool(page, "bycoda browser");
    await page.getByRole("button", { name: "Open website", exact: true }).click();
    await expect(
      page.getByRole("img", { name: "Shared bycoda browser", exact: true }),
    ).toBeVisible();
    const trigger = page.getByRole("button", { name: "Browser viewport", exact: true });
    await trigger.click();
    await page.getByRole("button", { name: /^Preset:/ }).click();
    const fourK = page.getByRole("option", { name: "4K (3840 × 2160)", exact: true });
    await expect(fourK).toBeVisible();
    await page.screenshot({
      animations: "disabled",
      path: `temp/verification/browser-profiles/viewport-menu-${theme}-${width}.png`,
    });
    await fourK.click();
    await expect(page.getByRole("button", { name: /^Preset:/ })).toHaveAccessibleName(
      "Preset: 4K (3840 × 2160)",
    );
  });
}

test("tools share a compact responsive top bar", async ({ page }) => {
  for (const width of [390, 768, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${fixture}?detached=1`);
    await selectTool(page, "bycoda browser");
    // Tool navigation is a visible tablist; the machine (and workspace when
    // there is room) sit in the same row's trailing slot.
    const bar = page.locator(".host-tools-topbar");
    const context = bar.locator(".host-tools-contextbar");
    await expect(context.getByRole("button", { name: /^Tool computer:/ })).toBeVisible();
    expect(await bar.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    const tabs = bar.getByRole("tablist", { name: "Conversation tool selection", exact: true });
    if (width >= NARROW_TOOLS_WIDTH) {
      // Wide panes keep the visible tab strip.
      await expect(tabs.getByRole("tab")).toHaveCount(5);
      await expect(tabs.getByRole("tab", { name: "bycoda browser", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      for (const tab of await tabs.getByRole("tab").all()) await expect(tab).toBeVisible();
    } else {
      // Narrow panes swap it for one named selector that shows the current tool.
      await expect(tabs.getByRole("tab")).toHaveCount(0);
      const selector = bar.getByRole("button", {
        name: "Conversation tool selection",
        exact: true,
      });
      await expect(selector).toContainText("bycoda browser");
      await selector.click();
      await expect(page.getByRole("menuitemradio")).toHaveCount(5);
      await expect(
        page.getByRole("menuitemradio", { name: "bycoda browser", exact: true }),
      ).toBeChecked();
      await page.keyboard.press("Escape");
      await expect(selector).toBeFocused();
    }
    const barBox = (await bar.boundingBox())!;
    const contextBox = (await context.boundingBox())!;
    expect(barBox.height).toBeLessThan(44);
    expect(contextBox.height).toBeLessThan(44);
    expect(contextBox.y).toBeGreaterThanOrEqual(barBox.y - 1);
    expect(contextBox.y + contextBox.height).toBeLessThanOrEqual(barBox.y + barBox.height + 1);
    await page.screenshot({ path: `temp/verification/2026-10-15-tools-topbar/${width}.png` });
  }
});
test("device preview uses the dock height with compact controls", async ({ page }) => {
  for (const width of [390, 520, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 988 });
    await page.goto(`${fixture}?detached=1&lang=tr`);
    await selectTool(page, "Cihazlar");
    // Opening the panel only observes the device host; connecting is explicit.
    await page.getByRole("button", { name: "Cihazları bağla", exact: true }).click();
    await page.getByRole("button", { name: "Emülatörü başlat", exact: true }).click();
    const image = page.getByRole("img", { name: "Geçerli cihaz ekranı" });
    await expect(image).toBeVisible();
    const preview = page.locator(".device-panel-stage");
    const bounds = (await preview.boundingBox())!;
    expect(bounds.height).toBeGreaterThan(988 * 0.5);
    await expect(page.locator(".device-panel-setup")).toHaveCount(0);
    await page.getByRole("button", { name: "Cihaz seçenekleri", exact: true }).click();
    await page.getByRole("button", { name: "Kurulum ve erişim", exact: true }).click();
    await expect(page.locator(".device-panel-setup-summary")).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("switch", { name: "Cihaz kontrolüne izin ver" })).toHaveCount(0);
    expect(
      await page.getByRole("tabpanel").evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
    ).toBe(true);
    const ratio = await image.evaluate((node: HTMLImageElement) => {
      const rect = node.getBoundingClientRect();
      return {
        displayed: rect.width / rect.height,
        original: node.naturalWidth / node.naturalHeight,
      };
    });
    expect(ratio.displayed).toBeCloseTo(ratio.original, 2);
    await page.screenshot({
      path: `temp/verification/2026-10-13-device-panel/device-panel-${width}.png`,
      animations: "disabled",
    });
  }
});
for (const action of ["Process details", "Stop", "Restart"]) {
  test(`reveals ${action} controls in a compact server panel`, async ({ page }) => {
    await page.setViewportSize({ width: 726, height: 660 });
    await page.goto(fixture);
    await selectTool(page, "Development servers");
    // Restart stays a toolbar button; Process details and Stop live in the Actions menu.
    const server = page.getByRole("complementary", { name: "Demo dev server", exact: true });
    if (action === "Restart")
      await server.getByRole("button", { name: action, exact: true }).click();
    else {
      await server.getByRole("button", { name: "Actions", exact: true }).click();
      await page.getByRole("menuitem", { name: action, exact: true }).click();
    }
    const details = page.getByRole("region", { name: "Selected process details" });
    await expect(details).toBeFocused();
    await expect(details).toBeInViewport();
    expect(
      await page.evaluate(() =>
        (window as any).hostToolCalls.some((call: { method: string }) =>
          ["devServers.stop", "devServers.kill", "devServers.restart"].includes(call.method),
        ),
      ),
    ).toBe(false);
  });
}

test("agent work shows the shared page and the targeted emulator in one conversation dock", async ({
  page,
}) => {
  for (const theme of ["light", "dark"]) {
    await page.goto(`${fixture}?devicesReady&agentWatching&theme=${theme}`);
    const show = (input: Record<string, unknown>) =>
      page.evaluate((input) => (window as any).hostToolsUiApi("ui.tools.open", input), input);
    const dock = page.locator(".tools-workspace-dock");
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 800 });
      await show({ tab: "browser", projectHost: true });
      await expect(dock.locator("input").filter({ visible: true }).first()).toHaveValue(
        "https://example.test/agent",
      );
      await expect(dock.locator(".host-browser-panel img").first()).toBeVisible();
      await page.screenshot({
        path: `temp/verification/live-preview/browser-${theme}-${width}.png`,
      });
      await show({ tab: "devices", projectHost: true, deviceId: "second-emulator" });
      await expect(
        dock.getByRole("button", { name: "Selected device: Second Android emulator", exact: true }),
      ).toBeVisible();
      await expect(dock.locator("[data-device-screen] img")).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(() =>
            (window as any).hostToolCalls.some(
              (call: { method: string; params: { deviceId?: string } }) =>
                call.method === "devices.capture" && call.params.deviceId === "second-emulator",
            ),
          ),
        )
        .toBe(true);
      await expect(dock.locator(".tools-workspace-pane")).toHaveCount(1);
      await page.screenshot({
        path: `temp/verification/live-preview/devices-${theme}-${width}.png`,
      });
    }
  }
});

test("direct UI API opens devices on the right, selects a Mac, moves and closes only its conversation panel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(fixture);
  const api = (
    action: string,
    input: Record<string, unknown> = {},
    context?: { cwd: string; sessionId: string; title: string },
  ) =>
    page.evaluate(
      ({ action, input, context }) => (window as any).hostToolsUiApi(action, input, context),
      { action, input, context },
    );
  const opened = await api("ui.tools.open", {
    tab: "devices",
    placement: "right",
    machineId: "fixture-mac",
  });
  expect(opened).toMatchObject({
    open: true,
    placement: "right",
    panels: [{ tab: "devices", machine: "machine:fixture-mac", mounted: true }],
  });
  const dock = page.locator(".tools-workspace-dock");
  // A docked pane is narrow, so the current tool shows in the one named selector.
  await expect(
    dock.getByRole("button", { name: "Conversation tool selection", exact: true }),
  ).toContainText("Devices");
  await expect(page.locator(".tools-workspace")).toHaveAttribute("data-placement", "right");
  await expect(dock.getByRole("button", { name: /Fixture MacBook/ }).first()).toBeVisible();
  await api("ui.tools.open", { tab: "logs" });
  await expect(dock.getByRole("tabpanel", { name: "Logs", exact: true })).toBeVisible();
  expect((await api("ui.tools.status")).panels).toHaveLength(1);
  const foreign = {
    cwd: "G:/demo/foreign",
    sessionId: "foreign-session",
    title: "Other conversation",
  };
  await api("ui.tools.open", { placement: "right" }, foreign);
  await api("ui.tools.place", { placement: "left" });
  await expect(page.locator(".tools-workspace")).toHaveAttribute("data-placement", "left");
  await api("ui.tools.close");
  await expect(page.locator(".tools-workspace-pane")).toHaveCount(1);
  expect((await api("ui.tools.status", {}, foreign)).open).toBe(true);
  expect((await api("ui.tools.status")).open).toBe(false);
  await expect(api("ui.tools.open", { machineId: "missing-machine" })).rejects.toThrow(
    "no longer connected",
  );
  expect((await api("ui.tools.status")).open).toBe(false);
});

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`shows neutral log canvas, source prefixes and six distinct severity colors: ${theme} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(fixture + `?log-levels=1&theme=${theme}`);
    await selectTool(page, "Logs");
    const timeline = page.locator(".runtime-logs-timeline");
    await expect(timeline.locator('[data-level="success"]')).toHaveCount(1);
    for (const kind of ["server", "browser"]) {
      const row = timeline.locator(`.runtime-log-row[data-source="${kind}"]`).first();
      await expect(
        row.locator(".runtime-log-meta").getByRole("img", {
          name: kind === "server" ? "Server" : "Browser",
          exact: true,
        }),
      ).toBeVisible();
    }
    const colors = await timeline.evaluate((area) =>
      ["error", "warn", "info", "debug", "http", "success"].map(
        (level) =>
          getComputedStyle(area.querySelector(`[data-level="${level}"] .runtime-log-level`)!).color,
      ),
    );
    expect(new Set(colors).size).toBe(6);
    const neutral = await timeline.evaluate((area) => getComputedStyle(area).backgroundColor);
    const channels = (neutral.match(/\d+(?:\.\d+)?/g) ?? []).slice(0, 3).map(Number);
    expect(channels).toHaveLength(3);
    expect(Math.max(...channels) - Math.min(...channels)).toBeLessThanOrEqual(8);
    const first = timeline
      .locator('.runtime-log-row[data-source="browser"][data-level="info"]')
      .first();
    await first.getByRole("checkbox").check();
    await expect(first).toHaveAttribute("data-surface-variant", "selected");
    await first.locator("summary").click();
    await expect(first.locator(".runtime-log-full-message")).toBeVisible();
    await expect(first.locator(".runtime-log-object-tree")).toContainText("example");
    const error = timeline
      .locator('.runtime-log-row[data-source="browser"][data-level="error"]')
      .first();
    await error.locator("summary").click();
    await expect(error.locator("pre").last()).toContainText("loadActivity");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `temp/verification/component-families/log-row-${theme}-${width}.png`,
    });
    await first.getByRole("checkbox").uncheck();
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    const filters = page.getByRole("dialog", { name: "Log filters", exact: true });
    await filters.getByRole("button", { name: "Log level: All levels", exact: true }).click();
    await page.getByRole("option", { name: "HTTP", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(timeline.locator(".runtime-log-row")).toHaveCount(1);
    await expect(timeline.getByText("GET /dashboard 200 in 12ms", { exact: true })).toBeVisible();
  });
}

test("resource charts show empty and sampled states without overflow", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.goto(fixture);
  await selectTool(page, "Resource usage");
  const panel = page.getByRole("region", { name: "bycoda resource diagnostics", exact: true });
  await expect(
    panel.getByText("Take a sample to start the charts.", { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: "temp/verification/2026-10-13-resource-usage/empty.png" });
  await panel.getByRole("button", { name: "Sample now", exact: true }).click();
  await expect(panel.locator(".resource-value").first()).toHaveText("2.4%");
  await expect(panel.getByRole("meter", { name: "Computer memory" })).toHaveAttribute(
    "aria-valuenow",
    "50",
  );
  await expect(panel.locator(".resource-chart-point")).toHaveCount(2);
  await expect(panel.locator(".resource-history-caption")).toContainText("1 / 60");
  await expect(panel.getByRole("button", { name: "Measurement details" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await page.screenshot({ path: "temp/verification/2026-10-13-resource-usage/sampled.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel.getByRole("button", { name: "Sample now", exact: true })).toBeVisible();
  const overflow = await panel.evaluate((element) => element.scrollWidth > element.clientWidth);
  expect(overflow).toBe(false);
  await page.screenshot({
    path: "temp/verification/2026-10-13-resource-usage/narrow.png",
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

async function selectOption(page: Page, scope: Page | Locator, label: string, option: string) {
  await scope.getByRole("button", { name: new RegExp(`^${label}:`) }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("starts live logs and moves a separate panel without covering the workspace", async ({
  page,
}) => {
  await page.goto(fixture);
  await selectTool(page, "Logs");
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  const reads = await page.evaluate(
    () =>
      (window as unknown as { hostToolCalls: { method: string }[] }).hostToolCalls.filter(
        (call) => call.method === "runtimeLogs.read",
      ).length,
  );
  expect(reads).toBeGreaterThan(0);
  const placement = page.getByRole("button", { name: "Panel placement", exact: true });
  await placement.click();
  await expect(page.getByRole("menu", { name: "Panel placement", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(placement).toBeFocused();
  await placement.click();
  await page.getByRole("menuitem", { name: "Move Logs to layout", exact: true }).click();
  const dock = page.getByRole("complementary", { name: "Tool panels" });
  await expect(dock).toBeVisible();
  await expect(dock.locator(".tools-workspace-toolbar")).toHaveCount(1);
  await expect(dock.locator(".host-tools-heading")).toHaveCount(0);
  await expect(dock.getByRole("button", { name: "Close panels", exact: true })).toHaveCount(0);
  await expect(dock.getByRole("button", { name: "Open in new window", exact: true })).toHaveText(
    "",
  );
  for (const placement of ["left", "top", "right", "bottom"]) {
    const trigger = dock.getByRole("button", { name: /^Placement:/ });
    await trigger.click();
    await page
      .getByRole("menuitemradio", {
        name: `Dock ${placement}`,
        exact: true,
      })
      .click();
    await expect(page.locator(".tools-workspace")).toHaveAttribute("data-placement", placement);
  }
  const dockPlacement = dock.getByRole("button", { name: /^Placement:/ });
  await dockPlacement.click();
  await page.keyboard.press("Escape");
  await expect(dockPlacement).toBeFocused();
  await expect(
    dock.getByText("Demo development server ready on port 5173", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: "temp/verification/2026-10-13-tools-toolbar/layout-wide.png",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "temp/verification/2026-10-13-tools-toolbar/layout-narrow.png" });
  await dock.getByRole("button", { name: "Close panel", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(
    false,
  );
  await page.screenshot({
    path: "temp/verification/2026-10-12-tools-usability/browser/layouts/logs-narrow.png",
  });
});

test("inspects unified logs, prepares an agent draft and clears a scoped view", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(fixture);
  await selectTool(page, "Logs");
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  const panel = page.getByRole("region", { name: "Runtime logs", exact: true });
  const timeline = page.getByRole("region", { name: "Log timeline", exact: true });
  await expect(timeline.getByText("Workspace loaded", { exact: true })).toBeVisible();
  await expect(
    timeline.getByText("Demo development server ready on port 5173", { exact: true }),
  ).toBeVisible();
  await expect(timeline.getByText("Failed to fetch project activity", { exact: true })).toHaveCount(
    1,
  );
  await panel.getByRole("button", { name: "Pause", exact: true }).click();
  await panel.getByRole("button", { name: "Filters", exact: true }).click();
  const filters = page.getByRole("dialog", { name: "Log filters", exact: true });
  await filters.getByRole("button", { name: "Log level: All levels", exact: true }).click();
  await page.getByRole("option", { name: "Error", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(timeline.getByText("Workspace loaded", { exact: true })).toHaveCount(0);
  await timeline.locator("details").first().locator("summary").click();
  await expect(timeline.getByText("Stack trace", { exact: true })).toBeVisible();
  await timeline.getByRole("checkbox").first().check();
  await panel.getByRole("button", { name: "Add to conversation", exact: true }).click();
  const draft = await page.evaluate(
    () => (window as unknown as { hostLogsDraft: string }).hostLogsDraft,
  );
  expect(draft).toContain("Failed to fetch project activity");
  expect(draft).toMatch(/untrusted/i);
  await panel.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Clear view", exact: true }).click();
  // The cleared (empty) view also offers its own Refresh; the toolbar one comes first.
  await panel.getByRole("button", { name: "Refresh", exact: true }).first().click();
  await expect(timeline.getByText("Failed to fetch project activity", { exact: true })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await selectOption(page, page, "Tool computer", "Fixture MacBook");
  await expect(
    timeline.getByText("MacBook development server ready on port 5173", { exact: true }),
  ).toBeVisible();
  await expect(
    timeline.getByText("Demo development server ready on port 5173", { exact: true }),
  ).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("keeps the log workspace within narrow and wide layouts", async ({ page }) => {
  await page.goto(fixture);
  await selectTool(page, "Logs");
  await expect(
    page
      .getByRole("region", { name: "Log timeline", exact: true })
      .getByText("Workspace loaded", { exact: true }),
  ).toBeVisible();
  for (const width of [1100, 393]) {
    await page.setViewportSize({ width, height: 820 });
    await page.screenshot({
      path: `temp/verification/2026-10-12-tools-usability/browser/layouts/loaded-${width}.png`,
    });
    await expect(
      page.getByRole("button", { name: "Add to conversation", exact: true }),
    ).toBeVisible();
    const logBox = await page.locator(".runtime-logs-timeline").boundingBox();
    expect(logBox!.height).toBeGreaterThan(120);
    await expect(page.getByRole("button", { name: "Filters", exact: true })).toBeInViewport();
    await page.getByRole("button", { name: "Website monitors", exact: true }).click();
    await expect(page.getByLabel("Website port or URL")).toBeInViewport();
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "Add to conversation", exact: true })
      .scrollIntoViewIfNeeded();
    await expect(
      page.getByRole("button", { name: "Add to conversation", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow).toBe(false);
    await page.screenshot({
      path: `temp/verification/2026-10-12-tools-usability/browser/logs/logs-${width}.png`,
      fullPage: true,
    });
  }
});

{
  // The picker's contents do not depend on the theme: one run.
  const theme = "light";
  test(`lists the local tool machine once in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${fixture}?theme=${theme}`);
    await selectTool(page, "bycoda browser");
    await page.getByRole("button", { name: /^Tool computer:/ }).click();
    const picker = page.getByRole("listbox", { name: "Tool computer" });
    const local = picker.getByRole("option", { name: /This computer/ });
    await expect(local).toHaveCount(1);
    await expect(local).toHaveAttribute("aria-selected", "true");
    await expect(picker.getByRole("option", { name: "Fixture MacBook" })).toBeVisible();
    await page.screenshot({ path: `temp/verification/local-machine-picker/${theme}.png` });
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`lists the remote project Host once in Devices at ${width}px in ${theme} mode`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${fixture}?remote-machine-picker&theme=${theme}`);
    await selectTool(page, "Devices");
    const machine = page.getByRole("button", { name: /^Tool computer:/ });
    await expect(machine).toHaveAccessibleName("Tool computer: Fixture MacBook");
    await machine.click();
    const picker = page.getByRole("listbox", { name: "Tool computer" });
    const owner = picker.getByRole("option", { name: /Fixture MacBook/ });
    const local = picker.getByRole("option", { name: "This computer" });
    await expect(owner).toHaveCount(1);
    await expect(owner).toContainText("Project computer");
    await expect(owner).toHaveAttribute("aria-selected", "true");
    await local.click();
    await machine.click();
    await expect(local).toHaveAttribute("aria-selected", "true");
    await page.screenshot({
      path: `temp/verification/project-host-picker/${theme}-${width}.png`,
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Setup and access", exact: true }).click();
    const setup = page.getByRole("dialog", { name: "Setup and access" });
    await setup.getByRole("button", { name: /^Tool computer:/ }).click();
    await expect(owner).toHaveCount(1);
    await expect(owner).toContainText("Project computer");
    await expect(local).toHaveAttribute("aria-selected", "true");
    await page.screenshot({
      path: `temp/verification/project-host-picker/setup-${theme}-${width}.png`,
      animations: "disabled",
    });
  });
}

test("switching from the project host clears the previous browser controls", async ({ page }) => {
  await page.goto(fixture);
  await selectTool(page, "bycoda browser");
  const machine = page.getByRole("button", { name: /^Tool computer:/ });
  await expect(machine).toHaveAccessibleName("Tool computer: This computer");
  await page.getByRole("button", { name: "Open website", exact: true }).click();
  await expect(
    page.getByRole("img", {
      name: "Shared bycoda browser",
    }),
  ).toBeVisible();
  const liveView = page.getByRole("button", { name: "Live view", exact: true });
  if ((await liveView.getAttribute("aria-pressed")) !== "true") await liveView.click();
  await selectOption(page, page, "Tool computer", "Fixture MacBook");
  await expect(page.getByRole("button", { name: "Open website", exact: true })).toBeEnabled();
  await expect(
    page.getByRole("img", {
      name: "Shared bycoda browser",
    }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Live view", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    page.getByRole("heading", { name: "Shared bycoda browser, Fixture MacBook", exact: true }),
  ).toBeVisible();
  await selectTool(page, "Resource usage");
  await page.getByRole("button", { name: "Sample now", exact: true }).click();
  const routing = await page.evaluate(() =>
    (
      window as unknown as {
        hostToolCalls: {
          method: string;
          target?: { kind: string; machineId?: string };
          params: Record<string, unknown>;
        }[];
      }
    ).hostToolCalls.map(({ method, target, params }) => ({ method, target, params })),
  );
  expect(routing.some((call) => call.method === "browser.open" && !call.target)).toBe(true);
  expect(
    routing.some(
      (call) => call.method === "resources.read" && call.target?.machineId === "fixture-mac",
    ),
  ).toBe(true);
  expect(routing.every(({ target, params }) => !target || !("projectId" in params))).toBe(true);
  expect(
    routing
      .filter((call) => call.target && call.method.startsWith("browser."))
      .every(
        (call) =>
          call.params.sessionId === "fixture-session" &&
          (call.target?.kind !== "machine" ||
            typeof call.params.ownerPresentationScope === "string"),
      ),
  ).toBe(true);
  await selectTool(page, "Development servers");
  await expect(machine).toHaveCount(0);
});

test("shows grouped server ports, reviews impact and offers force after graceful stop", async ({
  page,
}) => {
  await page.goto(fixture);
  await selectTool(page, "Development servers");
  const list = page.getByRole("list", { name: "Development servers", exact: true });
  const server = list.getByRole("listitem", { name: "Demo dev server", exact: true });
  await expect(server.getByRole("button")).toHaveAttribute("aria-pressed", "true");
  const selection = page.getByRole("complementary", { name: "Demo dev server", exact: true });
  await selection.getByRole("button", { name: /^Address:/ }).click();
  await expect(
    page.getByRole("option", { name: "http://127.0.0.1:5173", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("option", { name: "http://[::1]:5173", exact: true })).toBeVisible();
  await page.getByRole("option", { name: "http://[::1]:5173", exact: true }).click();
  await expect(selection.getByRole("button", { name: /^Address:/ })).toContainText(
    "http://[::1]:5173",
  );
  await selection.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Stop", exact: true }).click();
  const details = page.getByRole("region", { name: "Selected process details" });
  await expect(details.getByText("5173, 5174", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as unknown as { hostToolCalls: { method: string }[] }).hostToolCalls.filter(
        (call) => call.method === "devServers.stop" || call.method === "devServers.kill",
      ),
    ),
  ).toHaveLength(0);
  await details.getByRole("button", { name: "Confirm graceful stop" }).click();
  await expect(details.getByRole("button", { name: "Confirm force terminate" })).toBeVisible();
  await details.getByRole("button", { name: "Confirm force terminate" }).click();
  await expect(server.getByText("Stopped", { exact: true })).toBeVisible();
  const signals = await page.evaluate(() =>
    (
      window as unknown as { hostToolCalls: { method: string; params: unknown }[] }
    ).hostToolCalls.filter(
      (call) => call.method === "devServers.stop" || call.method === "devServers.kill",
    ),
  );
  expect(signals.map((call) => call.method)).toEqual(["devServers.stop", "devServers.kill"]);
  expect(signals[1].params).toMatchObject({
    id: "fixture-dev-server",
    identity: { pid: 90001, startedAt: "fixture-birth" },
    tree: true,
  });
});

test("shows unavailable external logs and asks for explicit restart information", async ({
  page,
}) => {
  await page.goto(fixture);
  await selectTool(page, "Development servers");
  await page.getByRole("button", { name: /External server/ }).click();
  const external = page.getByRole("complementary", { name: "External server", exact: true });
  await expect(external.getByText(/Project association uncertain/)).toBeVisible();
  await external.getByRole("button", { name: "Restart", exact: true }).click();
  const details = page.getByRole("region", { name: "Selected process details" });
  await expect(details.getByRole("button", { name: "Confirm restart" })).toBeDisabled();
  await details.getByRole("button", { name: "Show logs" }).click();
  await expect(details.getByText("Logs are unavailable for this external process.")).toBeVisible();
  await expect(page.getByLabel("Restart command")).toHaveValue("");
  await expect(page.getByLabel("Restart working directory")).toHaveValue("");
});

test("development server tools fit wide and narrow terminal docks", async ({ page }) => {
  for (const width of [1000, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(fixture);
    await selectTool(page, "Development servers");
    await expect(
      page.getByRole("listitem", { name: "Demo dev server", exact: true }),
    ).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
    await page.screenshot({
      path: `temp/verification/2026-10-12-tools-usability/browser/servers/tools-${width}.png`,
      fullPage: true,
    });
  }
});
test("opens the browser and sends input directly from the preview", async ({ page }) => {
  await page.goto(fixture);
  await selectTool(page, "bycoda browser");
  await page.getByRole("button", { name: "Open website", exact: true }).click();
  await expect(
    page.getByRole("img", {
      name: "Shared bycoda browser",
    }),
  ).toBeVisible();
  await page.getByRole("img", { name: "Shared bycoda browser", exact: true }).click();
  await expect(page.getByLabel("Direct browser input")).toBeFocused();
  await page.keyboard.insertText("Example text");
  await page.keyboard.press("Enter");
  const inputs = () =>
    page.evaluate(() =>
      (
        window as unknown as {
          hostToolCalls: { method: string; params: Record<string, unknown> }[];
        }
      ).hostToolCalls.filter((call) => call.method === "browser.input"),
    );
  await expect.poll(inputs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        params: expect.objectContaining({
          kind: "text",
          text: "Example text",
          leaseId: "fixture-lease",
          sessionId: "fixture-session",
        }),
      }),
      expect.objectContaining({ params: expect.objectContaining({ kind: "key", key: "Enter" }) }),
    ]),
  );
  await page.getByRole("button", { name: "Back", exact: true }).click();
  const preview = page.getByRole("img", { name: "Shared bycoda browser", exact: true });
  await preview.dispatchEvent("pointerdown", { button: 4, bubbles: true, cancelable: true });
  await expect
    .poll(async () =>
      (await inputs())
        .filter((call) => call.params.kind === "history")
        .map((call) => call.params.direction),
    )
    .toEqual(["back", "forward"]);
  await expect(
    page.getByRole("button", { name: "Browser controls and setup", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Control active", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Refresh frame" })).toBeEnabled();
  await page.keyboard.press("F6");
  await expect(page.getByRole("textbox", { name: "Website address", exact: true })).toBeFocused();
});
test("starts, boots and captures a device and stops live viewing on tab change", async ({
  page,
}) => {
  await page.goto(fixture);
  await selectTool(page, "Devices");
  // Opening the panel only observes the device host; connecting is explicit.
  await expect(page.getByRole("button", { name: "Connect devices", exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { hostToolCalls: { method: string }[] }).hostToolCalls.filter(
          (call) => call.method === "devices.start",
        ).length,
    ),
  ).toBe(0);
  await page.getByRole("button", { name: "Connect devices", exact: true }).click();
  await expect(
    page.getByRole("button", {
      name: "Selected device: Demo Android emulator",
      exact: true,
    }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { hostToolCalls: { method: string }[] }).hostToolCalls.filter(
          (call) => call.method === "devices.start",
        ).length,
    ),
  ).toBe(1);
  await expect(page.getByRole("switch", { name: "Allow device control", exact: true })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Device options", exact: true }).click();
  await page.getByRole("button", { name: "Add device to conversation", exact: true }).click();
  await expect(page.getByText("Device added to draft.", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  expect(
    await page.evaluate(() => (window as unknown as { hostToolDraft: string }).hostToolDraft),
  ).toContain("demo-emulator");
  await expect(page.getByRole("button", { name: "Capture", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Start emulator", exact: true }).click();
  await expect(page.getByRole("img", { name: "Current device screen" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Live view", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("button", { name: "Home", exact: true })).toBeEnabled();
  await expect(page.getByText("App name or bundle ID", { exact: true })).not.toBeVisible();
  await page.getByRole("button", { name: "Choose app to open", exact: true }).click();
  await expect(page.getByText("App name or bundle ID", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await selectTool(page, "Resource usage");
  await page.getByRole("button", { name: "Sample now" }).click();
  await expect(page.getByText("140 MB", { exact: true })).toBeVisible();
  const count = await page.evaluate(
    () =>
      (window as unknown as { hostToolCalls: { method: string }[] }).hostToolCalls.filter(
        (call) => call.method === "devices.capture",
      ).length,
  );
  await page.waitForTimeout(1300);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { hostToolCalls: { method: string }[] }).hostToolCalls.filter(
          (call) => call.method === "devices.capture",
        ).length,
    ),
  ).toBe(count);
});
for (const locale of ["en", "tr"]) {
  for (const width of [360, 390, 760, 1440]) {
    test(`actual detached tools show five panels at ${width}px in ${locale}`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${fixture}?detached=1&lang=${locale}`);
      await expect(page.locator(".host-tools-window")).toBeVisible();
      const names =
        locale === "en"
          ? ["Devices", "bycoda browser", "Development servers", "Logs", "Resource usage"]
          : [
              "Cihazlar",
              "bycoda tarayıcısı",
              "Geliştirme sunucuları",
              "Loglar",
              "Kaynak kullanımı",
            ];
      const toolTabs = page.getByRole("tablist", {
        name: locale === "en" ? "Conversation tool selection" : "Konuşma aracı seçimi",
        exact: true,
      });
      const wideTools = width >= NARROW_TOOLS_WIDTH;
      if (wideTools) {
        await expect(toolTabs.getByRole("tab")).toHaveCount(5);
        for (const name of names)
          await expect(toolTabs.getByRole("tab", { name, exact: true })).toBeVisible();
      } else {
        await expect(toolTabs.getByRole("tab")).toHaveCount(0);
        await expect(
          page.getByRole("button", {
            name: locale === "en" ? "Conversation tool selection" : "Konuşma aracı seçimi",
            exact: true,
          }),
        ).toBeVisible();
      }
      for (let index = 0; index < 5; index++) {
        await selectTool(page, names[index]);
        await expect(page.getByRole("tabpanel")).toBeVisible();
        await expect(page.locator(".host-tools-content .host-tool-panel:visible")).toBeVisible();
        if (index === 0) {
          // Opening the panel only observes the device host; connecting is explicit.
          await page
            .getByRole("button", {
              name: locale === "en" ? "Connect devices" : "Cihazları bağla",
              exact: true,
            })
            .click();
          await expect(
            page
              .locator(".device-panel-rail")
              .getByRole("button", { name: /Demo Android emulator/ }),
          ).toBeVisible();
        }
        if (index === 1)
          await expect(
            page.getByRole("button", {
              name: locale === "en" ? "Open website" : "Web sitesini aç",
              exact: true,
            }),
          ).toBeEnabled();
        if (index === 2)
          await expect(
            page.getByRole("listitem", { name: "Demo dev server", exact: true }),
          ).toBeVisible();
        await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
        if (index === 1) {
          await page
            .getByRole("button", {
              name: locale === "en" ? "Open website" : "Web sitesini aç",
              exact: true,
            })
            .click();
          await expect(page.locator(".host-browser-frame")).toBeVisible();
        }
        if (index === 3) {
          await expect(page.getByText("Workspace loaded", { exact: true })).toBeVisible();
        }
        if (index === 4) {
          await page
            .getByRole("button", {
              name: locale === "en" ? "Sample now" : "Şimdi örnekle",
              exact: true,
            })
            .click();
          await expect(
            page.getByText(locale === "en" ? "2.4%" : "%2,4", { exact: true }),
          ).toBeVisible();
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        ).toBe(true);
        await page.screenshot({
          path: `${captures}/detached-${locale}-${width}-panel-${index}.png`,
          animations: "disabled",
        });
        const overflow = await page.getByRole("tabpanel").evaluate((element) => ({
          width: element.clientWidth,
          scrollWidth: element.scrollWidth,
          offenders: [...element.querySelectorAll("*")]
            .filter(
              (child) =>
                child.getBoundingClientRect().right > element.getBoundingClientRect().right + 1,
            )
            .map((child) => ({
              tag: child.tagName,
              class: child.className,
              width: child.getBoundingClientRect().width,
            }))
            .slice(0, 8),
        }));
        expect(overflow.scrollWidth <= overflow.width + 1, JSON.stringify(overflow)).toBe(true);
        if ([0, 1, 3, 4].includes(index)) {
          const selectors = [page.locator(".host-tools-machine").getByRole("button")];
          if (index === 0)
            selectors.push(
              page
                .locator(".device-panel-rail")
                .getByRole("button", { name: /Demo Android emulator/ }),
            );
          if (index === 3) {
            selectors.push(
              page.getByRole("button", {
                name: locale === "en" ? "Filters" : "Filtreler",
                exact: true,
              }),
            );
          }
          for (const [selectorIndex, trigger] of selectors.entries()) {
            await trigger.click();
            const dialog = page.getByRole("dialog").last();
            await expect(dialog).toBeVisible();
            const bounds = await dialog.boundingBox();
            expect(bounds).not.toBeNull();
            expect(bounds!.x).toBeGreaterThanOrEqual(0);
            expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1);
            expect(bounds!.y).toBeGreaterThanOrEqual(0);
            expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(901);
            await page.screenshot({
              path: `${captures}/detached-${locale}-${width}-dropdown-${index}-${selectorIndex}.png`,
              animations: "disabled",
            });
            await page.keyboard.press("Escape");
            await expect(trigger).toBeFocused();
          }
        }
      }
      if (wideTools) {
        // Roving tab focus: Home and End move selection and focus along the tablist.
        const first = toolTabs.getByRole("tab", { name: names[0], exact: true });
        const last = toolTabs.getByRole("tab", { name: names[4], exact: true });
        await last.focus();
        await page.keyboard.press("Home");
        await expect(first).toBeFocused();
        await expect(first).toHaveAttribute("aria-selected", "true");
        await page.keyboard.press("End");
        await expect(last).toBeFocused();
        await expect(last).toHaveAttribute("aria-selected", "true");
      }
      expect(errors).toEqual([]);
    });
  }
}

test("keeps preview separate from explicit website log monitoring", async ({ page }) => {
  await page.goto(fixture + "?detached=1");
  await selectTool(page, "bycoda browser");
  await page.getByLabel("Website address").fill("http://localhost:5173");
  await page.getByRole("button", { name: "Open website", exact: true }).click();
  await expect(
    page.getByRole("img", {
      name: "Shared bycoda browser",
    }),
  ).toBeVisible();
  const monitorStarts = () =>
    page.evaluate(
      () =>
        (window as unknown as { hostToolCalls: { method: string }[] }).hostToolCalls.filter(
          (call) => call.method === "runtimeLogs.monitors.start",
        ).length,
    );
  expect(await monitorStarts()).toBe(0);
  await selectTool(page, "Logs");
  await expect(page.getByText("Workspace loaded", { exact: true })).toBeVisible();
  expect(await monitorStarts()).toBe(0);
  const logAreaBefore = await page.locator(".runtime-logs-timeline").boundingBox();
  await expect(page.getByRole("button", { name: /^Filters and options/ })).toHaveCount(0);
  const logAreaAfter = await page.locator(".runtime-logs-timeline").boundingBox();
  expect(logAreaAfter!.height).toBe(logAreaBefore!.height);
  await page.getByRole("button", { name: "Website monitors", exact: true }).click();
  await page.getByLabel("Website port or URL").fill("http://localhost:5173");
  await page.getByRole("button", { name: "Open website and capture logs", exact: true }).click();
  await expect(page.getByLabel("Website port or URL")).toHaveValue("");
  expect(await monitorStarts()).toBe(1);
  await expect(page.getByRole("button", { name: "Stop monitor", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop monitor", exact: true }).click();
  await expect(page.getByRole("button", { name: "Stop monitor", exact: true })).toHaveCount(0);
});

test("finds servers by port and name and retains list scroll across updates and scan failures", async ({
  page,
}) => {
  await page.goto(fixture + "?detached=1&servers=many");
  await selectTool(page, "Development servers");
  const search = page.getByLabel("Find server", { exact: true });
  const list = page.getByRole("list", { name: "Development servers", exact: true });
  await expect(list.locator(":scope > li")).toHaveCount(26);
  await search.fill("5173");
  await expect(list.locator(":scope > li")).toHaveCount(1);
  await expect(list.getByRole("listitem", { name: "Demo dev server", exact: true })).toBeVisible();
  await search.fill("external");
  await expect(list.locator(":scope > li")).toHaveCount(1);
  await expect(list.getByRole("listitem", { name: "External server", exact: true })).toBeVisible();
  await search.fill("");
  const panel = page.getByRole("tabpanel");
  await panel.evaluate((element) => {
    element.scrollTop = 750;
  });
  const scrollBefore = await panel.evaluate((element) => element.scrollTop);
  expect(scrollBefore).toBeGreaterThan(0);
  // The reading position is the row under the viewport: a banner inserted above the
  // list may move scrollTop (scroll anchoring) but must not move what the user reads.
  const anchor = list.locator(":scope > li").nth(12);
  const anchorTop = async () => (await anchor.boundingBox())!.y;
  const anchoredAt = await anchorTop();
  const controls = page.getByRole("region", { name: "Development servers", exact: true });
  const refresh = () =>
    controls
      .getByRole("button", { name: "Refresh", exact: true })
      .evaluate((button: HTMLButtonElement) => button.click());
  await page.evaluate(() => {
    (
      window as unknown as { hostToolFixture: { scanDelayMs: number } }
    ).hostToolFixture.scanDelayMs = 150;
  });
  await refresh();
  await expect(list.locator(":scope > li")).toHaveCount(26);
  await expect(page.locator('.dev-servers-panel[aria-busy="true"]')).toHaveCount(0);
  await expect.poll(anchorTop).toBeCloseTo(anchoredAt, 0);
  await page.evaluate(() => {
    (
      window as unknown as { hostToolFixture: { scanFailure: boolean } }
    ).hostToolFixture.scanFailure = true;
  });
  await refresh();
  await expect(
    page.getByText("Showing the last successful scan. Retry to update.", { exact: true }),
  ).toBeAttached();
  await expect(list.locator(":scope > li")).toHaveCount(26);
  await expect.poll(anchorTop).toBeCloseTo(anchoredAt, 0);
  await page.evaluate(() => {
    const fixture = (
      window as unknown as { hostToolFixture: { scanFailure: boolean; updateServer: () => void } }
    ).hostToolFixture;
    fixture.scanFailure = false;
    fixture.updateServer();
  });
  await page
    .getByRole("button", { name: "Try again", exact: true })
    .evaluate((button: HTMLButtonElement) => button.click());
  await expect(
    list.getByRole("listitem", { name: "Updated preview server", exact: true }),
  ).toBeAttached();
  await expect.poll(anchorTop).toBeCloseTo(anchoredAt, 0);
});

test("compact browser keeps preview and keyboard controls usable at all panel widths", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["dark", "light"]) {
    for (const width of [390, 800, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${fixture}?detached=1`);
      await page.evaluate(
        (theme) => document.documentElement.classList.toggle("theme-light", theme === "light"),
        theme,
      );
      await selectTool(page, "bycoda browser");
      const panel = page.locator(".host-browser-panel");
      await expect(panel.getByRole("button", { name: "Open website", exact: true })).toBeEnabled();
      await expect(
        panel.getByRole("button", { name: "Browser controls and setup", exact: true }),
      ).toHaveCount(0);
      await expect(page.getByRole("dialog", { name: "Browser controls and setup" })).toHaveCount(0);
      const address = panel.getByRole("textbox", { name: "Website address" });
      await address.focus();
      await page.keyboard.press("Enter");
      await expect(panel.locator(".host-browser-frame")).toBeVisible();
      await expect(
        panel.getByRole("button", { name: "Select element and add to composer", exact: true }),
      ).toBeVisible();
      await expect(panel.getByRole("button", { name: "Live view", exact: true })).toBeEnabled();
      expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      const canvasBox = await panel.locator(".host-browser-preview").boundingBox();
      expect(canvasBox!.height).toBeGreaterThan((await panel.boundingBox())!.height * 0.75);
      const preview = await panel.locator(".host-browser-stage").boundingBox();
      await expect(panel.locator(".host-browser-side")).toHaveCount(0);
      const panelBox = await panel.boundingBox();
      expect(preview!.width).toBeGreaterThan(panelBox!.width * 0.9);
      await page.screenshot({
        path: `temp/verification/2026-10-15-browser-workbench/${theme}-${width}.png`,
        animations: "disabled",
      });
      await panel.getByRole("button", { name: "Browser viewport", exact: true }).click();
      // The page follows the panel until an explicit size is chosen.
      await page.getByRole("button", { name: /^Preset: Fit to panel/ }).click();
      await page.getByRole("option", { name: "Desktop (1280 × 720)", exact: true }).click();
      await expect(page.getByRole("radio", { name: "Actual size", exact: true })).toBeEnabled();
      await page.getByRole("radio", { name: "Actual size", exact: true }).click();
      await page.keyboard.press("Escape");
      // The frame takes the chosen size once the page has been resized.
      await expect
        .poll(async () => (await panel.locator(".host-browser-frame").boundingBox())?.width)
        .toBeGreaterThanOrEqual(1279);
      const scrollablePreview = panel.locator(".host-browser-preview");
      if (width < 1280) {
        expect(
          await scrollablePreview.evaluate((node) => node.scrollWidth > node.clientWidth),
        ).toBe(true);
        await scrollablePreview.evaluate((node) => {
          node.scrollLeft = 160;
        });
        expect(await scrollablePreview.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
      }
      expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      await panel.getByRole("button", { name: "Browser viewport", exact: true }).click();
      await page.getByRole("radio", { name: "Fit preview", exact: true }).click();
      await page.keyboard.press("Escape");
      await expect(panel.locator(".host-browser-frame")).toHaveAttribute("tabindex", "0");
    }
  }
  await page.setViewportSize({ width: 1920, height: 640 });
  await page.goto(`${fixture}?detached=1`);
  await selectTool(page, "bycoda browser");
  const shortPanel = page.locator(".host-browser-panel");
  await expect(shortPanel.getByRole("button", { name: "Open website", exact: true })).toBeEnabled();
  await shortPanel.getByRole("textbox", { name: "Website address" }).focus();
  await page.keyboard.press("Enter");
  const shortCanvas = await shortPanel.locator(".host-browser-preview").boundingBox();
  expect(shortCanvas!.height).toBeGreaterThan((await shortPanel.boundingBox())!.height * 0.7);
  expect(shortCanvas!.width).toBeGreaterThan(1800);
  await page.screenshot({
    path: "temp/verification/2026-10-15-browser-workbench/dark-1920x640.png",
    animations: "disabled",
  });
  expect(errors).toEqual([]);
});
for (const [theme, width] of [
  ["light", 390],
  ["dark", 1440],
] as const) {
  test(`shared AUX log filters ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${fixture}?theme=${theme}`);
    await selectTool(page, "Logs");
    const trigger = page.getByRole("button", { name: "Filters", exact: true });
    await trigger.click();
    const filters = page.getByRole("dialog", { name: "Log filters", exact: true });
    await expect(filters).toBeVisible();
    await filters.getByRole("radio", { name: /^Server/ }).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(filters.getByRole("radio", { name: /^Browser/ })).toBeChecked();
    await filters.getByRole("button", { name: "Reset filters", exact: true }).click();
    await expect(filters.getByRole("radio", { name: /^All/ })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(filters).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `temp/verification/2026-10-16-ui-system/W5b-AUX-logs-${theme}-${width}.png`,
      animations: "disabled",
    });
    expect(
      await page.evaluate(() =>
        (window as any).hostToolCalls.filter((call: any) =>
          [
            "runtimeLogs.monitors.start",
            "devServers.stop",
            "devServers.kill",
            "devServers.restart",
          ].includes(call.method),
        ),
      ),
    ).toEqual([]);
  });
}

test("shared host danger feedback preserves server selection and recovery in both themes", async ({
  page,
}) => {
  for (const theme of ["light", "dark"]) {
    await page.setViewportSize({ width: 390, height: 820 });
    await page.goto(`${fixture}?detached=1&theme=${theme}`);
    await selectTool(page, "Development servers");
    const servers = page.getByRole("list", { name: "Development servers", exact: true });
    const selected = servers.getByRole("button", { name: /Demo dev server/ });
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    await page.evaluate(() => {
      (
        window as unknown as { hostToolFixture: { scanFailure: boolean } }
      ).hostToolFixture.scanFailure = true;
    });
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const error = page.getByRole("alert").filter({ hasText: "Could not refresh servers." });
    await expect(error).toBeVisible();
    await expect(error).toHaveClass(/bycoda-arc/);
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    await expect(servers.getByRole("listitem")).toHaveCount(2);
    expect(await page.locator("body").evaluate((node) => node.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.evaluate(() => {
      (
        window as unknown as { hostToolFixture: { scanFailure: boolean } }
      ).hostToolFixture.scanFailure = false;
    });
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(error).toHaveCount(0);
    await expect(selected).toHaveAttribute("aria-pressed", "true");
  }
});

for (const { theme, width } of themeByWidth([800, 1280]))
  test(`final browser panel states ${theme} ${width}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${fixture}?theme=${theme}`);
    await selectTool(page, "bycoda browser");
    await page.getByRole("button", { name: "Open website", exact: true }).click();
    await expect(
      page.getByRole("img", {
        name: "Shared bycoda browser",
      }),
    ).toBeVisible();
    await page.screenshot({
      path: `temp/verification/browser-direct-controls/browser-${theme}-${width}.png`,
      animations: "disabled",
    });
    await page.getByRole("button", { name: "Browser viewport", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Browser viewport", exact: true })).toBeVisible();
    await page.screenshot({
      path: `temp/verification/browser-direct-controls/viewport-${theme}-${width}.png`,
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Browser viewport", exact: true })).toHaveCount(
      0,
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

for (const { theme, width } of themeByWidth([800, 1280]))
  test(`native browser page and agent control ${theme} ${width}`, async ({ page }) => {
    // Linux has no native page, and CI runs this there.
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "platform", { get: () => "Win32" }),
    );
    await page.setViewportSize({ width, height: 800 });
    const captured = (name: string) =>
      page.screenshot({
        animations: "disabled",
        path: `temp/verification/fast-surfaces/browser-${name}-${theme}-${width}.png`,
      });
    const slot = page.locator("[data-embedded-browser]");
    const address = page.locator(".host-browser-toolbar input");
    for (const native of ["agent", "person"]) {
      await page.goto(`${fixture}?theme=${theme}&native=${native}`);
      await selectTool(page, "bycoda browser");
      await address.fill("https://example.test/");
      await address.press("Enter");
      await expect(slot).toBeVisible();
      if (native === "agent") {
        const takeControl = page.getByRole("button", { name: "Take control", exact: true });
        await expect(takeControl).toBeVisible();
        await captured("native-agent-holds");
        // A page that changes size under the agent refuses the agent's next step.
        const held = await slot.boundingBox();
        await takeControl.click();
        await expect(takeControl).toBeHidden();
        expect(await slot.boundingBox()).toEqual(held);
      }
      await captured(`native-${native}`);
      expect(await page.evaluate(() => (window as any).nativeBrowserCalls)).toContain(
        "embedded_browser_layout",
      );
    }
    await page.goto(`${fixture}?theme=${theme}`);
    await selectTool(page, "bycoda browser");
    await address.fill("https://example.test/");
    await address.press("Enter");
    await expect(page.locator(".host-browser-frame")).toBeVisible();
    await captured("stream");
  });
