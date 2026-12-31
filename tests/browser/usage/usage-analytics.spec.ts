import { expect, test, type Page } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";

test("usage surfaces stay compact in both themes and show hour context on hover", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 960 });
      await page.goto(
        `/tests/browser/usage/usage-budgets.html?page=1&analytics=1&stress=1&theme=${theme}`,
      );
      await expect(page.locator(".usage-analytics")).toHaveAttribute("aria-busy", "false");
      const activeMetrics = await page.locator(".usage-active-metrics").evaluate((dl) => {
        const rects = [...dl.children].map((item) => item.getBoundingClientRect());
        return {
          containerType: getComputedStyle(dl).containerType,
          widths: rects.map((rect) => rect.width),
          distinctLefts: new Set(rects.map((rect) => Math.round(rect.left))).size,
        };
      });
      expect(activeMetrics.containerType).toBe("normal");
      expect(activeMetrics.widths).toHaveLength(4);
      expect(activeMetrics.widths.every((itemWidth) => itemWidth >= 100)).toBe(true);
      expect(activeMetrics.distinctLefts).toBe(4);
      for (const view of ["Overview", "Projects", "Time analysis", "Limits"]) {
        await page.getByRole("tab", { name: view, exact: true }).click();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.screenshot({
          path: `temp/verification/usage-polish-20261110/${view.replaceAll(" ", "-")}-${theme}-${width}.png`,
          fullPage: true,
          animations: "disabled",
          style:
            "html, body, #root, [data-settings-scroller] { block-size: auto !important; max-block-size: none !important; overflow: visible !important; }",
        });
        if (view === "Limits") {
          await page
            .locator('.usage-account[aria-label="Grok Build, Default account"]')
            .screenshot({
              path: `temp/verification/usage-polish-20261110/Grok-row-${theme}-${width}.png`,
              animations: "disabled",
            });
        }
        if (view === "Time analysis") {
          const hour = page.locator('.usage-hour-cell:not([data-level="0"])').first();
          await hour.hover();
          const tooltip = page.getByRole("tooltip");
          await expect(tooltip).toContainText("GPT-5.5");
          await expect(tooltip).toContainText("Claude Sonnet 4.6");
          await expect(tooltip).toContainText(/app|portal/);
          await page.screenshot({
            path: `temp/verification/usage-polish-20261110/Hour-tooltip-${theme}-${width}.png`,
            animations: "disabled",
          });
          await hour.click();
          await expect(page.locator(".usage-hour-cell")).toHaveCount(24);
          const grid = page.locator(".usage-week-grid");
          expect(
            await grid
              .locator('[role="row"]')
              .evaluateAll((rows) => rows.every((row) => row.children.length === 2)),
          ).toBe(true);
        }
      }
      await page.goto(`/tests/browser/usage/usage-budgets.html?footer=1&theme=${theme}`);
      const chip = page.getByRole("button", { name: "Grok Build usage details", exact: true });
      await expect(chip).toBeVisible();
      await page.screenshot({
        path: `temp/verification/usage-polish-20261110/Footer-${theme}-${width}.png`,
        animations: "disabled",
      });
      await chip.click();
      await expect(
        page.getByRole("dialog", { name: "Grok Build usage details", exact: true }),
      ).toBeVisible();
      await page.screenshot({
        path: `temp/verification/usage-polish-20261110/Footer-details-${theme}-${width}.png`,
        animations: "disabled",
      });
    }
  }
  expect(errors).toEqual([]);
});
async function select(page: Page, label: string, value: string) {
  await page.getByRole("button", { name: new RegExp(`^${label}:`) }).click();
  await page.getByRole("option", { name: value, exact: true }).click();
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`chart tooltips require a fresh hover dwell ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 960 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.install();
    await page.goto(`/tests/browser/usage/usage-budgets.html?page=1&analytics=1&theme=${theme}`);
    await expect(page.locator(".usage-analytics")).toHaveAttribute("aria-busy", "false");

    const trend = page.locator('[data-usage-chart="trend"]');
    const slider = trend.getByRole("slider");
    await slider.scrollIntoViewIfNeeded();
    const plot = (await slider.boundingBox())!;
    const chartCursor = trend.locator("[data-scrubbing]");
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
    await page.mouse.move(plot.x + plot.width * 0.5, plot.y + 10);
    await page.clock.runFor(300);
    await page.mouse.move(plot.x + plot.width * 0.01, plot.y + 10);
    await page.clock.runFor(449);
    await expect(chartCursor).toHaveCount(0);
    await page.clock.runFor(1);
    await expect(chartCursor).toHaveCount(1);
    await expect(slider).toHaveAttribute("aria-valuenow", "1");
    await page.clock.resume();
    await page.screenshot({
      path: `temp/verification/tooltip-dwell/trend-${theme}-${width}.png`,
    });

    await page.getByRole("tab", { name: "Time analysis", exact: true }).click();
    await select(page, "Date range", "90 days");
    const calendar = page.locator('[data-usage-chart="calendar"]');
    const cells = calendar.getByRole("gridcell");
    // Days that arrive during the hover restart its dwell, and the pointer does not move again.
    await expect(cells.first()).toBeVisible();
    await expect(page.locator(".usage-analytics")).toHaveAttribute("aria-busy", "false");
    await cells.first().scrollIntoViewIfNeeded();
    const first = (await cells.nth(0).boundingBox())!;
    const second = (await cells.nth(1).boundingBox())!;
    const bubble = calendar.locator('[class*="_bubble_"]');
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
    await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
    await page.clock.runFor(300);
    await page.mouse.move(second.x + second.width / 2, second.y + second.height / 2);
    await page.clock.runFor(449);
    await expect(bubble).toHaveCSS("opacity", "0");
    await page.clock.runFor(1);
    // The fade needs frames after React shows the bubble. A slow runner can show it
    // only once the paused clock has stopped again, so let the clock run from here.
    await page.clock.resume();
    await expect(bubble).toHaveCSS("opacity", "1");
    await page.screenshot({
      path: `temp/verification/tooltip-dwell/calendar-${theme}-${width}.png`,
    });
  });
}

async function openFilters(page: Page) {
  await page.getByRole("button", { name: /^Filters(?: \(\d+\))?$/, exact: true }).click();
}

test("usage values and chart table follow the selected language", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/usage/usage-budgets.html?page=1&analytics=1&lang=tr");
  await expect(page.locator(".usage-analytics")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator(".usage-metrics strong").first()).toContainText(/,\d{2}/);
  await expect(page.locator(".usage-metrics strong").first()).toContainText("$");
  const trend = page.locator('[data-usage-chart="trend"]');
  await trend.locator("summary").click();
  await expect(trend.locator("details").getByRole("table")).toBeVisible();
  await expect(trend.locator("details").getByRole("table")).toContainText(/%\d+,\d/);
});
test("keeps primary usage visible before optional detail at narrow widths", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    await page.goto(`/tests/browser/usage/usage-budgets.html?page=1&analytics=1&theme=${theme}`);
    await expect(page.locator(".usage-analytics")).toHaveAttribute("aria-busy", "false");
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.locator(".usage-metrics > :visible")).toHaveCount(3);
      const trend = page.locator('[data-usage-chart="trend"]');
      // The trend starts within two thirds of a screen below the analytics header, under the KPI
      // stack; the account's Active time card above the analytics is not part of this budget.
      const analytics = (await page.locator(".usage-analytics").boundingBox())!;
      expect((await trend.boundingBox())!.y - analytics.y).toBeLessThan(600);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `temp/verification/2026-10-22-design-audit/usage/overview-${theme}-${width}.png`,
        fullPage: true,
        animations: "disabled",
      });
    }
    const usageDetails = page.locator(".usage-details-disclosure");
    await usageDetails.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(usageDetails).toHaveAttribute("open", "");
    await expect(page.locator(".usage-metrics > :visible")).toHaveCount(7);
    await expect(page.locator(".usage-facts")).toBeVisible();
  }
});
for (const [theme, width] of [
  ["dark", 1280],
  ["light", 390],
] as const) {
  test(`usage explores exact same-day time ranges, filters and session coverage ${theme}`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/usage/usage-budgets.html?page=1&analytics=1&theme=${theme}`);
    await expect(page.locator(".usage-analytics")).toHaveAttribute("aria-busy", "false");
    await expect(page.locator('[data-usage-chart="trend"] .bycoda-arc-chart svg')).toBeVisible();
    await expect(page.locator('[data-usage-chart="share"] .bycoda-arc-chart svg')).toBeVisible();
    await page.screenshot({
      path: `temp/verification/2026-10-22-design-audit/usage/overview-${theme}.png`,
      fullPage: true,
      animations: "disabled",
    });
    // The date range lives in the toolbar: choosing Custom opens a popover holding the exact picker.
    await select(page, "Date range", "Custom");
    await page.getByRole("button", { name: "Date and time range", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Date and time range", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("grid")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("dialog", { name: "Custom date and time", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Date and time range", exact: true }).click();
    await expect(dialog).toBeVisible();
    const date = await page.evaluate(() => {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    });
    await dialog.getByLabel("Start date and time", { exact: true }).fill(`${date}T14:00`);
    await dialog.getByLabel("Start date and time", { exact: true }).press("Enter");
    await dialog.getByLabel("End date and time", { exact: true }).fill(`${date}T13:00`);
    await dialog.getByLabel("End date and time", { exact: true }).press("Enter");
    const applyRange = dialog.getByRole("button", { name: "Apply", exact: true });
    await expect(applyRange).toHaveAccessibleName("Apply");
    await expect(applyRange).toBeDisabled();
    await dialog.getByLabel("End date and time", { exact: true }).fill(`${date}T18:00`);
    await dialog.getByLabel("End date and time", { exact: true }).press("Enter");
    await expect(applyRange).toBeEnabled();
    await applyRange.click();
    await expect(dialog).toBeHidden();
    await select(page, "Resolution", "Hourly");
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-usage-chart="trend"] figure table tbody tr')).toHaveCount(4);
    await page.getByRole("tab", { name: "Time analysis", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Day and hour activity" })).toBeVisible();
    await expect(page.locator('[data-usage-chart="trend"]')).toHaveCount(0);
    await expect(page.locator(".usage-metrics")).toHaveCount(0);
    await expect(page.locator(".usage-hour-cell")).toHaveCount(24);
    await select(page, "Time grouping", "15 minutes");
    await expect(page.locator('[data-usage-chart="hourly"] table tbody tr')).toHaveCount(16);
    await page.screenshot({
      path: `temp/verification/2026-10-22-design-audit/usage/time-${theme}.png`,
      fullPage: true,
      animations: "disabled",
    });
    await openFilters(page);
    const filters = page.getByRole("dialog", { name: "Filters", exact: true });
    await filters.getByRole("button", { name: /^Provider:/ }).click();
    await page.getByRole("option", { name: "Codex", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    const activeFilter = page.getByRole("button", { name: "Filters (1)", exact: true });
    await expect(activeFilter.locator("[data-count-badge]")).toHaveText("1");
    await page.screenshot({
      path: `${process.env.BYCODA_BADGE_CAPTURE_DIR ?? "temp/verification/usage-filter-count"}/${process.env.BYCODA_BADGE_CAPTURE_PHASE ?? "after"}-usage-${theme}.png`,
    });
    await page.getByRole("tab", { name: "Projects", exact: true }).click();
    await expect(page.locator('[data-usage-chart="trend"]')).toHaveCount(0);
    await expect(page.locator(".usage-metrics")).toHaveCount(0);
    await openFilters(page);
    await expect(
      page.getByRole("button", { name: "Group by: Project", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "Recorded sessions" })).toBeVisible();
    const downloadEvent = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export CSV", exact: true }).click();
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toBe("bycoda-usage.csv");
    await page.getByRole("button", { name: /Fixture session$/ }).click();
    await expect(page.getByText("turns with duration", { exact: false }).first()).toBeVisible();
    await openFilters(page);
    await page.getByRole("button", { name: "Reset filters", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("tab", { name: "Limits", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Limit history", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(errors).toEqual([]);
    // Only the limit history follows the date range here, so no toolbar control precedes the panels.
    await expect(
      page.locator(".usage-analytics-actions").getByRole("button", { name: /^Date range:/ }),
    ).toHaveCount(0);
  });
}
for (const { theme, width } of [
  { theme: "light", width: 1280 },
  { theme: "light", width: 800 },
  { theme: "dark", width: 1280 },
  { theme: "dark", width: 800 },
]) {
  test(`shows every provider's usage and a readable single hour ${theme} ${width}`, async ({
    page,
  }) => {
    const shot = (name: string) =>
      page.screenshot({
        path: `temp/verification/usage-providers/${name}-${theme}-${width}.png`,
        fullPage: true,
        animations: "disabled",
      });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/usage/usage-budgets.html?page=1&ledger=1&theme=${theme}`);
    await expect(page.locator(".usage-analytics")).toHaveAttribute("aria-busy", "false");
    const share = page.locator('[data-usage-chart="share"]');
    for (const provider of ["Claude Code", "Codex", "Antigravity", "Grok Build"])
      await expect(share.getByRole("button", { name: provider })).toContainText("$");
    await expect(share.getByRole("button", { name: "Cursor" })).toContainText("Not reported");
    await expect(page.getByRole("button", { name: "Claude Opus 5.6" })).toHaveCount(1);
    await shot("overview");
    await page.getByRole("tab", { name: "Projects", exact: true }).click();
    await expect(page.getByRole("button", { name: "Export CSV", exact: true })).toBeVisible();
    await shot("projects");
    // One hour picked in the grid is drawn in quarter hours, not as one bar of a whole day.
    await page.getByRole("tab", { name: "Time analysis", exact: true }).click();
    await page
      .locator('.usage-hour-cell[data-usage-hour^="9:"]:not([data-level="0"])')
      .last()
      .click();
    const hourly = page.locator('[data-usage-chart="hourly"]');
    await expect(hourly.locator("table tbody tr")).toHaveCount(4);
    await expect(hourly).toContainText("09:00 – 10:00");
    await shot("time-hour");
    await page.getByRole("tab", { name: "Overview", exact: true }).click();
    await expect(page.locator('[data-usage-chart="trend"] figure table tbody tr')).toHaveCount(4);
    await shot("overview-hour");
    await page.getByRole("tab", { name: "Limits", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Limit history", exact: true })).toBeVisible();
    await shot("limits");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
}

test("usage analytics and exact date/time controls are localized in Turkish", async ({ page }) => {
  await page.goto("/tests/browser/usage/usage-budgets.html?page=1&analytics=1&lang=tr");
  await expect(page.getByRole("tab", { name: "Genel bakış", exact: true })).toBeVisible();
  const trend = page.locator('[data-usage-chart="trend"]');
  const series = trend.locator('button[aria-pressed="true"]');
  await expect(series.first()).toBeVisible();
  while (await series.count()) await series.first().click();
  await expect(trend.getByText("Gösterilecek seriyi seçin", { exact: true })).toBeVisible();
  await expect(trend.getByText("Choose a series to show", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /^Tarih aralığı:/ }).click();
  await page.getByRole("option", { name: "Özel", exact: true }).click();
  await page.getByRole("button", { name: "Tarih ve saat aralığı", exact: true }).click();
  await expect(page.getByLabel("Başlangıç tarihi ve saati", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Bitiş tarihi ve saati", { exact: true })).toBeVisible();
});

test("uses the full settings width, distinguishes views and follows configured account colors", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/usage/usage-budgets.html?page=1&analytics=1");
  await expect(page.locator(".usage-analytics")).toHaveAttribute("aria-busy", "false");
  // The shared settings column expands from 66.5rem to 76rem with 32px padding on each side.
  const analytics = page.locator(".usage-analytics");
  await expect(analytics).toHaveCSS("width", "1000px");
  await page.locator(".bycoda-settings-workbench").evaluate((element) => {
    element.setAttribute("data-settings-maximized", "");
  });
  await expect(analytics).toHaveCSS("width", "1152px");
  const colors = () =>
    page
      .locator('[data-usage-chart="trend"]')
      .evaluate((root) =>
        Array.from(root.querySelectorAll<HTMLElement>("[style]")).map((node) =>
          node.style.getPropertyValue("--series"),
        ),
      );
  await expect.poll(colors).toContain("hsl(211 92% 62%)");
  await page.evaluate(() =>
    (window as unknown as { recolorUsageFixture: (color: string) => void }).recolorUsageFixture(
      "pink",
    ),
  );
  await expect.poll(colors).toContain("hsl(330 70% 62%)");
  await expect
    .poll(() =>
      page
        .locator('[data-usage-chart="share"] path[data-key="codex"]')
        .evaluate((node) => (node as SVGElement).style.getPropertyValue("--slice")),
    )
    .toBe("hsl(330 70% 62%)");
  await page.screenshot({
    path: "temp/verification/2026-10-22-design-audit/usage/overview-wide.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("tab", { name: "Projects", exact: true }).click();
  await expect(page.locator('[data-usage-chart="trend"]')).toHaveCount(0);
  await openFilters(page);
  await expect(page.getByRole("button", { name: "Group by: Project", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /portal$/ })).toBeVisible();
  await page.screenshot({
    path: "temp/verification/2026-10-22-design-audit/usage/projects-wide.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("tab", { name: "Time analysis", exact: true }).click();
  await expect(page.locator(".usage-hour-cell")).toHaveCount(168);
  const grid = page.getByRole("grid", { name: "Day and hour activity", exact: true });
  expect(await grid.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await grid.getByRole("gridcell").first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(grid.getByRole("gridcell").nth(7)).toBeFocused();
  await page.screenshot({
    path: "temp/verification/2026-10-22-design-audit/usage/time-wide.png",
    fullPage: true,
    animations: "disabled",
  });
  await select(page, "Date range", "90 days");
  await expect(page.locator('[data-usage-chart="calendar"] [role="grid"]')).toBeVisible();
  await page.screenshot({
    path: "temp/verification/2026-10-22-design-audit/usage/activity-calendar.png",
    fullPage: true,
    animations: "disabled",
  });
  for (const width of [1440, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await grid.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await page.screenshot({
    path: "temp/verification/2026-10-22-design-audit/usage/time-narrow.png",
    animations: "disabled",
  });
  await page.locator('[data-usage-chart="calendar"]').scrollIntoViewIfNeeded();
  await page.screenshot({
    path: "temp/verification/2026-10-22-design-audit/usage/calendar-narrow.png",
    animations: "disabled",
  });
});

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`shared usage quota hover and account dividers ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/usage/usage-budgets.html?page=1&analytics=1&theme=${theme}`);
    await page.getByRole("tab", { name: "Limits", exact: true }).click();
    const row = page.locator('[data-setting-id="show-remaining-usage"]');
    const toggle = row.getByRole("switch", { name: "Show remaining usage", exact: true });
    const initial = await toggle.getAttribute("aria-checked");
    // The switch is a plain toolbar label at the end of the section title row, not a settings row.
    await expect(row).toHaveCSS("background-image", "none");
    await expect(row).toHaveCSS("border-top-left-radius", "0px");
    const accounts = page.locator(".usage-accounts > .usage-account");
    await expect(accounts).toHaveCount(4);
    await expect(accounts.first()).toHaveCSS("border-bottom-width", "1px");
    await expect(accounts.last()).toHaveCSS("border-bottom-width", "0px");
    const colors = await accounts.first().evaluate((node) => {
      const probe = document.createElement("span");
      probe.style.borderTop = "1px solid var(--ui-settings-group-border)";
      node.append(probe);
      const expected = getComputedStyle(probe).borderTopColor;
      probe.remove();
      return { expected, actual: getComputedStyle(node).borderBottomColor };
    });
    expect(colors.actual).toBe(colors.expected);
    await page.mouse.move(width - 2, 2);
    await page.screenshot({
      path: `temp/verification/usage-surfaces/limits-${theme}-${width}.png`,
      fullPage: true,
    });
    // Hover and press add no row highlight; the label text is part of the switch's own hit area.
    await row.locator("span").first().hover();
    await expect(row).toHaveCSS("background-image", "none");
    await page.mouse.down();
    await expect(row).toHaveCSS("background-image", "none");
    await page.screenshot({
      path: `temp/verification/usage-surfaces/inert-press-${theme}-${width}.png`,
    });
    await page.mouse.up();
    await expect(toggle).toHaveAttribute("aria-checked", initial === "true" ? "false" : "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", initial!);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", initial === "true" ? "false" : "true");
    await toggle.focus();
    await expect(toggle).toBeFocused();
    await page.screenshot({
      path: `temp/verification/usage-surfaces/toggled-focus-${theme}-${width}.png`,
    });
    await page.reload();
    await page.getByRole("tab", { name: "Limits", exact: true }).click();
    await expect(
      page.getByRole("switch", { name: "Show remaining usage", exact: true }),
    ).toHaveAttribute("aria-checked", initial === "true" ? "false" : "true");
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`usage paint geometry ${theme} ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 960 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/usage/usage-budgets.html?page=1&analytics=1&stress=1&theme=${theme}`,
    );
    await expect(page.locator(".usage-analytics")).toHaveAttribute("aria-busy", "false");
    await page.getByRole("tab", { name: "Projects", exact: true }).click();
    const bars = page.locator(".usage-rank-track > span");
    await expect(bars.first()).toBeVisible();
    expect(
      await bars.evaluateAll((nodes) =>
        nodes.every((node) => {
          const width = node.getBoundingClientRect().width;
          return width > 0 && width <= node.parentElement!.getBoundingClientRect().width;
        }),
      ),
    ).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("rank.png"), animations: "disabled" });
    await page.getByRole("tab", { name: "Time analysis", exact: true }).click();
    await expect(page.locator(".usage-hour-cell")).toHaveCount(168);
    const grid = page.getByRole("grid", { name: "Day and hour activity", exact: true });
    await grid.getByRole("gridcell").first().focus();
    await page.keyboard.press("ArrowDown");
    await expect(grid.getByRole("gridcell").nth(7)).toBeFocused();
    await page.mouse.move(0, 0);
    await page.screenshot({ path: testInfo.outputPath("time.png"), animations: "disabled" });
    // An hour without usage would narrow the window to an empty period, so drill into one with data.
    await grid.locator('.usage-hour-cell:not([data-level="0"])').first().click();
    await expect(page.locator(".usage-hour-cell")).toHaveCount(24);
    expect(
      await grid.evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(" ").length),
    ).toBe(2);
    // Hour drilldown narrows the shared window; reset it before testing the seeded quota history.
    await page.goto(
      `/tests/browser/usage/usage-budgets.html?page=1&analytics=1&stress=1&theme=${theme}`,
    );
    await page.getByRole("tab", { name: "Limits", exact: true }).click();
    const plot = page.locator(".usage-quota-plot");
    await expect(plot).toBeVisible();
    await plot.scrollIntoViewIfNeeded();
    await expect(plot).toHaveCSS("margin-left", "36px");
    await expect(page.locator(".usage-quota-point").first()).toBeVisible();
    const points = await page.locator(".usage-quota-point").evaluateAll((nodes) =>
      nodes.map((node) => {
        const style = getComputedStyle(node);
        return [style.backgroundColor, style.left, style.bottom];
      }),
    );
    expect(
      points.every(
        ([color, left, bottom]) =>
          color !== "rgba(0, 0, 0, 0)" && parseFloat(left) >= 0 && parseFloat(bottom) >= 0,
      ),
    ).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("quota.png"), animations: "disabled" });
    await page.getByRole("button", { name: "Account color", exact: true }).first().click();
    await expect(page.getByRole("menu", { name: "Account color", exact: true })).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("account-colors.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
}
