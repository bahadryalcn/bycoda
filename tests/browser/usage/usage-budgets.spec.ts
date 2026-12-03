import { expect, test, type Page } from "@playwright/test";

for (const theme of ["light", "dark"]) {
  for (const width of [1280, 800]) {
    test(`signed-out usage account opens its own recovery ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/usage/usage-budgets.html?page=1&limits=1&signed-out&theme=${theme}`,
      );
      const account = page.getByRole("region", { name: "Claude Code · Work", exact: true });
      await expect(account.getByText("Signed out", { exact: true })).toHaveCount(0);
      await expect(account.getByRole("button", { name: "Sign in to Claude Code" })).toBeVisible();
      await expect(account.getByRole("button", { name: /Retry/ })).toHaveCount(0);
      await page.screenshot({
        path: `temp/verification/screenshot-errors/usage-account-${theme}-${width}.png`,
      });
      await account.getByRole("button", { name: "Sign in to Claude Code" }).click();
      const dialog = page.getByRole("dialog", { name: "Claude Code sign-in required" });
      await expect(dialog.getByRole("button", { name: "Sign in to Claude Code" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    });

    test(`compact limits contain account content ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/usage/usage-budgets.html?page=1&limits=1&stress=1&theme=${theme}`,
      );
      const accounts = page.locator(".usage-account");
      await expect(accounts).toHaveCount(5);
      await expect(accounts.nth(4)).toHaveAccessibleName("Grok Build · Default account");
      await expect(accounts.nth(4).getByText("81%", { exact: true })).toBeVisible();
      // The alert states the failure; the provider's own message sits behind "Details".
      await expect(accounts.nth(2).getByRole("alert")).toContainText("Account limits unavailable.");
      await accounts
        .nth(2)
        .getByRole("button", { name: /^Details/ })
        .click();
      await expect(page.getByText("Previous limits remain visible.")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(accounts.nth(2).getByRole("meter")).toHaveCount(2);
      await expect(accounts.nth(2).getByText("39%", { exact: true })).toBeVisible();
      await expect(accounts.nth(2).getByText("85%", { exact: true })).toBeVisible();
      await expect(accounts.nth(3).getByText("0%", { exact: true })).toBeVisible();
      const legend = page.locator(".usage-quota-legend-item");
      await expect(legend).toHaveCount(5);
      for (const account of [
        "codex:default",
        "claude:default",
        "claude:work",
        "claude:shared",
        "grok:default",
      ])
        await expect(
          page.locator(`.usage-quota-legend-item[data-account="${account}"]`),
        ).toBeVisible();
      const overflow = await accounts.evaluateAll((nodes) =>
        nodes.flatMap((node, index) => {
          const outer = node.getBoundingClientRect();
          return Array.from(node.querySelectorAll("h3, h4, [role=alert], [role=meter]"))
            .filter((child) => {
              const box = child.getBoundingClientRect();
              return (
                box.left < outer.left - 1 ||
                box.right > outer.right + 1 ||
                box.bottom > outer.bottom + 1
              );
            })
            .map((child) => `${index}: ${child.tagName}`);
        }),
      );
      expect(overflow).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `temp/verification/2026-11-10-usage-compact/limits-${theme}-${width}.png`,
        fullPage: true,
        animations: "disabled",
      });
      const history = page.locator(".usage-panel").filter({
        has: page.getByRole("heading", { name: "Limit history", exact: true }),
      });
      await history.scrollIntoViewIfNeeded();
      await history.screenshot({
        path: `temp/verification/2026-11-10-usage-compact/history-${theme}-${width}.png`,
        animations: "disabled",
      });
    });
  }
}

test("account retry refreshes only the failed account", async ({ page }) => {
  await page.goto("/tests/browser/usage/usage-budgets.html?page=1&limits=1&stress=1");
  const failed = page.locator(".usage-account").nth(2);
  await failed.getByRole("button", { name: /Retry/ }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { usageQuotaFetches: string[] }).usageQuotaFetches),
    )
    .toEqual(["work"]);
  await expect(page.locator(".usage-account").first().getByRole("meter").first()).toHaveAttribute(
    "aria-valuenow",
    "68",
  );
});

for (const [theme, width] of [
  ["dark", 1280],
  ["light", 390],
] as const) {
  test(`usage page keeps quota, analysis choices and privacy usable ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`/tests/browser/usage/usage-budgets.html?page=1&theme=${theme}`);
    const accounts = page.locator(".usage-account");
    await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(accounts).toHaveCount(0);
    await page.getByRole("tab", { name: "Limits", exact: true }).click();
    await expect(accounts).toHaveCount(4);
    await expect(accounts.first().getByRole("meter").first()).toHaveAttribute(
      "aria-valuenow",
      "68",
    );
    await expect(accounts.nth(1).getByText("18%", { exact: true })).toBeVisible();
    await expect(accounts.nth(2).getByRole("alert")).toContainText("Account limits unavailable.");
    await accounts
      .nth(2)
      .getByRole("button", { name: /^Details/ })
      .click();
    await expect(page.getByText("Work: Claude sign-in expired")).toBeVisible();
    await page.keyboard.press("Escape");
    const cards = await accounts.evaluateAll((nodes) =>
      nodes.map((node) => {
        const b = node.getBoundingClientRect();
        return { top: b.top, height: b.height };
      }),
    );
    for (const card of cards)
      for (const peer of cards)
        if (Math.abs(card.top - peer.top) < 2)
          expect(Math.abs(card.height - peer.height)).toBeLessThan(2);
    expect(await accounts.first().evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(
      340,
    );

    await page.screenshot({
      path: `temp/verification/2026-10-18-usage/usage-overview-${theme}-${width}.png`,
      animations: "disabled",
    });
    const cost = page.getByRole("tab", { name: "Overview", exact: true });
    await cost.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("heading", { name: "Recorded sessions" })).toBeVisible();
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Filters" })).toBeVisible();
    await page.keyboard.press("Escape");
    await cost.click();
    await page.getByRole("tab", { name: "Time analysis", exact: true }).click();
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Filters" })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByRole("tab", { name: "Limits", exact: true }).click();
    await page.getByRole("switch", { name: "Show remaining usage", exact: true }).click();
    await page.getByRole("tab", { name: "Limits", exact: true }).click();
    await expect(accounts.first().getByRole("meter").first()).toHaveAttribute(
      "aria-valuenow",
      "32",
    );
    await expect(accounts.first().getByText("used", { exact: true })).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.locator(".usage-toolbar").scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `temp/verification/2026-10-18-usage/usage-${theme}-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
    await page.getByRole("button", { name: "Add budget", exact: true }).click();
    const draft = page.getByLabel("Token capacity", { exact: true });
    await draft.fill("12345");
    await cost.click();
    await page.getByRole("tab", { name: "Limits", exact: true }).click();
    await expect(draft).toHaveValue("12345");
    expect(errors).toEqual([]);
  });
}

async function select(page: Page, label: string, option: string) {
  await page.getByRole("button", { name: new RegExp(`^${label}:`) }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
test("creates, edits, persists and removes a project token allocation", async ({ page }) => {
  await page.goto("/tests/browser/usage/usage-budgets.html");
  await page.getByRole("button", { name: "Add budget", exact: true }).click();
  await select(page, "Budget target", "C:/fixture/app");
  await page.getByLabel("Token capacity", { exact: true }).fill("10000");
  await page.getByLabel("Allocation (%)", { exact: true }).fill("25");
  await page.getByRole("button", { name: "Save budget", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save budget", exact: true })).toBeHidden();
  await expect(page.getByRole("heading", { name: "C:/fixture/app", exact: true })).toBeVisible();
  // Budget tokens weight cached reads at 10%: 1000 input + 200 output + 50 * 0.1.
  await expect(page.getByRole("meter")).toHaveAttribute("aria-valuenow", "1205");
  await expect(page.getByRole("meter")).toHaveAttribute("aria-valuemax", "2500");
  await page.reload();
  // A budget is named after its target; the editor has no separate name field.
  await expect(page.getByRole("heading", { name: "C:/fixture/app", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Allocation (%)", { exact: true }).fill("10");
  await page.getByRole("button", { name: "Save budget", exact: true }).click();
  await expect(page.getByText("Budget reached", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("button", { name: "Confirm delete", exact: true }).click();
  await expect(page.getByText("No usage budgets.", { exact: false })).toBeVisible();
});
test("supports session and workspace scopes and 5-hour account thresholds", async ({ page }) => {
  await page.goto("/tests/browser/usage/usage-budgets.html");
  await page.getByRole("button", { name: "Add budget", exact: true }).click();
  await select(page, "Scope", "Session");
  await select(page, "Budget target", "Fixture session · C:/fixture/app");
  await page.getByRole("button", { name: "Save budget", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Fixture session · C:/fixture/app" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add budget", exact: true }).click();
  await select(page, "Scope", "Workspace");
  await select(page, "Budget target", "Fixture workspace");
  await select(page, "Measurement", "Provider account threshold (%)");
  await select(page, "Period", "5 hours");
  await select(page, "Provider account", "Codex · Fixture account");
  await page.getByLabel("Account usage threshold (%)", { exact: true }).fill("30");
  await page.getByRole("button", { name: "Save budget", exact: true }).click();
  await expect(page.getByText("Codex · Fixture account", { exact: true })).toBeVisible();
  await expect(page.getByText("32.0% / 30.0%", { exact: false })).toBeVisible();
  await page.screenshot({
    path: "temp/test-results/usage-budgets/meters-dark.png",
    fullPage: true,
  });
});

test("shows Turkish budget controls", async ({ page }) => {
  await page.goto("/tests/browser/usage/usage-budgets.html?lang=tr");
  await page.getByRole("button", { name: "Bütçe ekle", exact: true }).click();
  await expect(page.getByLabel("Token kapasitesi", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Ayrılan pay (%)", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Bütçeyi kaydet", exact: true })).toBeVisible();
});
test("keeps the editor usable at narrow width in light theme and reduced motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/usage/usage-budgets.html?theme=light");
  await page.getByRole("button", { name: "Add budget", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Token capacity", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save budget", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    path: "temp/test-results/usage-budgets/editor-light-narrow.png",
    fullPage: true,
  });
});
for (const [theme, width, motion] of [
  ["light", 390, "off"],
  ["dark", 1440, "reduce"],
  ["dark", 1440, "auto"],
] as const) {
  test(`overview KPI ${theme} ${width} ${motion}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({
      reducedMotion: motion === "reduce" ? "reduce" : "no-preference",
    });
    await page.goto(
      `/tests/browser/usage/usage-budgets.html?overview=1&theme=${theme}&motion=${motion}`,
    );

    // Key numbers are plain exact text; there is no decorative reel to wait for.
    // Detail tiles live inside the closed "Usage details" disclosure and are not visible yet.
    const values = page.locator(".usage-metrics strong:visible");
    await expect(values).toHaveCount(3);
    const usageDetails = page.locator(".usage-details-disclosure");
    await usageDetails.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(usageDetails).toHaveAttribute("open", "");
    await expect(values).toHaveCount(7);
    await expect(values.nth(3)).toHaveText("1K");
    await expect(values.locator('[aria-hidden="true"]')).toHaveCount(0);
    await page.evaluate(() => {
      (window as any).refreshUsageFixture();
      (window as any).refreshUsageFixture();
    });
    await expect.poll(() => values.nth(3).textContent()).toBe("3K");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await expect(page.locator('[data-usage-chart="trend"] .bycoda-arc-chart svg')).toBeVisible();
    await page.screenshot({
      path: `temp/verification/2026-10-16-ui-system/W5b-AUX-kpi-${theme}-${motion}.png`,
      animations: "disabled",
    });
    expect(errors).toEqual([]);
  });
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [800, 1280]) {
    test(`visual callers usage decision account ${theme} ${width}`, async ({ page }) => {
      test.setTimeout(90_000);
      page.setDefaultTimeout(10_000);
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const shot = async (view: string) =>
        page.screenshot({
          path: `temp/verification/visual-callers-usage-decision-account/${view}-${theme}-${width}.png`,
        });
      for (const view of ["account", "decision", "api", "source-order", "grok", "contribution"]) {
        await page.goto(
          `/tests/browser/usage/usage-budgets.html?visualCaller=${view}&theme=${theme}`,
        );
        if (view === "account")
          await expect(
            page.getByText("No announcements right now.", { exact: true }),
          ).toBeVisible();
        if (view === "decision")
          await expect(
            page.getByRole("status").filter({ hasText: "Loading" }).first(),
          ).toBeVisible();
        if (view === "api")
          await expect(
            page.getByRole("dialog", { name: "API provider", exact: true }).getByRole("status"),
          ).toBeVisible();
        if (view === "source-order") {
          await page.getByRole("button", { name: "Fixture source order", exact: true }).click();
          await expect(
            page
              .getByRole("dialog", {
                name: "Fixture source order",
                exact: true,
              })
              .getByText("No sources connected", { exact: true }),
          ).toBeVisible();
        }
        if (view === "grok")
          await expect(
            page.getByRole("status").filter({ hasText: "Loading account limits" }),
          ).toBeVisible();
        if (view === "contribution")
          await expect(page.getByText("No records", { exact: true })).toBeVisible();
        await shot(view);
      }
      await page.goto(`/tests/browser/usage/usage-budgets.html?overview=1&theme=${theme}`);
      await expect(page.locator(".usage-analytics")).toHaveAttribute("aria-busy", "false");
      await page.evaluate(() => {
        const fixture = window as unknown as {
          holdUsageVisualReads: () => void;
          refreshUsageFixture: () => void;
        };
        fixture.holdUsageVisualReads();
        fixture.refreshUsageFixture();
      });
      // A refresh keeps the previous results and marks the page busy; the toolbar button shows progress.
      await expect(page.getByRole("button", { name: "Refresh usage", exact: true })).toBeVisible();
      await expect(page.locator(".usage-analytics")).toHaveAttribute("aria-busy", "true");
      await shot("overview-pending");
      await page.goto(`/tests/browser/usage/usage-budgets.html?theme=${theme}`);
      await expect(
        page.getByText("No usage budgets. Add a project, session or workspace budget."),
      ).toBeVisible();
      await shot("budgets-empty");
      await page.goto(
        `/tests/browser/usage/usage-budgets.html?page=1&limits=1&stress=1&theme=${theme}`,
      );
      await expect(page.locator(".usage-account")).toHaveCount(5);
      await expect(page.locator(".usage-account").nth(2).getByRole("alert")).toContainText(
        "Account limits unavailable.",
      );
      const grokHeading = page
        .locator('.usage-account[aria-label="Grok Build · Default account"] h4')
        .first();
      const separation = await grokHeading.evaluate((heading) => {
        const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
        let text = walker.nextNode();
        while (text && !text.textContent?.trim()) text = walker.nextNode();
        const range = document.createRange();
        range.selectNodeContents(text!);
        return (
          heading.querySelector(".usage-quota-reset")!.getBoundingClientRect().top -
          range.getBoundingClientRect().bottom
        );
      });
      expect(separation).toBeGreaterThanOrEqual(-1);
      await shot("page-limits-error");
    });
  }
}

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    test(`account shared selection and dividers ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/usage/usage-budgets.html?visualCaller=account-controls&theme=${theme}`,
      );
      const avatars = page.locator("[data-account-avatar]");
      await expect(avatars).toHaveCount(3);
      for (let n = 0; n < 3; n++) {
        await expect(avatars.nth(n)).toHaveCSS("width", n === 2 ? "32px" : "24px");
        await expect(avatars.nth(n).locator("span").first()).toHaveCSS("border-radius", "50%");
      }
      const news = page.getByRole("region", { name: "News" });
      const rows = news.locator("[data-settings-part=row]");
      await expect(rows).toHaveCount(3);
      await expect(rows.first()).toHaveCSS("border-top-width", "0px");
      await expect(rows.last()).toHaveCSS("border-top-width", "1px");
      await expect(rows.last()).toHaveCSS("border-bottom-width", "0px");
      await page.screenshot({
        path: `temp/verification/account-shared/${process.env.ACCOUNT_SHARED_PHASE ?? "after"}-news-${theme}-${width}.png`,
      });
      await page.getByRole("button", { name: "Open feedback fixture" }).click();
      const dialog = page.getByRole("dialog", {
        name: "Send feedback",
        exact: true,
      });
      const field = dialog.getByRole("textbox");
      await field.fill("Keep this unsent feedback draft.");
      await dialog.getByRole("radio", { name: "Problem", exact: true }).click();
      await page.keyboard.press("ArrowRight");
      const selected = dialog.getByRole("radio", {
        name: "Praise",
        exact: true,
      });
      await expect(selected).toBeChecked();
      await expect(selected).toBeFocused();
      await expect(field).toHaveValue("Keep this unsent feedback draft.");
      await page.screenshot({
        path: `temp/verification/account-shared/${process.env.ACCOUNT_SHARED_PHASE ?? "after"}-feedback-${theme}-${width}.png`,
      });
      const actual = await selected.evaluate((node) => {
        const p = document.createElement("span");
        // The selection ring is drawn inside the tile bounds (RadioTileGroup), so it is never clipped.
        p.style.boxShadow = "inset 0 0 0 2px var(--ui-selected-ring)";
        p.style.background = "var(--ui-tone-accent-subtle)";
        node.appendChild(p);
        const s = getComputedStyle(node),
          q = getComputedStyle(p);
        const result = {
          shadow: s.boxShadow,
          background: s.backgroundColor,
          expectedShadow: q.boxShadow,
          expectedBackground: q.backgroundColor,
        };
        p.remove();
        return result;
      });
      expect(actual.shadow).toBe(actual.expectedShadow);
      expect(actual.background).toBe(actual.expectedBackground);
    });
