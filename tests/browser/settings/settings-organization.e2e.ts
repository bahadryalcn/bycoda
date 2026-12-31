import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { themeByWidth } from "../support/uiLayoutAssertions";

test("inactive menu text follows the slider, persists and resets without dimming selection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/tests/browser/settings/settings.html?section=appearance&theme=dark&lang=en");
  const open = async () => {
    await page.getByRole("tab", { name: "Interface", exact: true }).click();
    await expect(page.locator("#setting-passive-text")).toBeVisible();
  };
  await open();
  const row = page.locator("#setting-passive-text");
  const slider = row.getByRole("slider");
  const colors = () =>
    page
      .locator("[data-category-group]")
      .evaluateAll((tabs) =>
        ["false", "true"].map(
          (state) =>
            getComputedStyle(tabs.find((tab) => tab.getAttribute("aria-selected") === state)!)
              .color,
        ),
      );
  await expect(slider).toHaveAttribute("aria-valuenow", "70");
  const before = await colors();
  await slider.press("End");
  await expect(slider).toHaveAttribute("aria-valuenow", "92");
  await expect.poll(async () => (await colors())[0]).not.toBe(before[0]);
  expect((await colors())[1]).toBe(before[1]);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("bycoda.appearancePreferences.v1") ?? "{}").passiveText,
      ),
    )
    .toBe(92);
  await page.reload();
  await open();
  await expect(slider).toHaveAttribute("aria-valuenow", "92");
  await row.getByRole("button", { name: "Restore default" }).click();
  await expect(slider).toHaveAttribute("aria-valuenow", "70");
  await expect.poll(colors).toEqual(before);
});

test("saved look action keeps the Turkish label inside its card", async ({ page }) => {
  for (const theme of ["light", "dark"]) {
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(
        `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=tr`,
      );
      const card = page.locator(".theme-saved-add");
      await expect(card).toHaveAccessibleName("Mevcut görünümü kaydet");
      const bounds = await card.evaluate((element) => {
        const outer = element.getBoundingClientRect();
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        const lines = [];
        while (walker.nextNode()) {
          if (!walker.currentNode.textContent?.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(walker.currentNode);
          for (const rect of range.getClientRects())
            lines.push({ left: rect.left, right: rect.right });
        }
        return { left: outer.left, right: outer.right, lines };
      });
      expect(bounds.lines.length).toBeGreaterThan(0);
      for (const line of bounds.lines) {
        expect(line.left).toBeGreaterThanOrEqual(bounds.left);
        expect(line.right).toBeLessThanOrEqual(bounds.right);
      }
      await page.screenshot({
        path: `temp/verification/settings-ux-20261113/final-saved-look-${theme}-${width}.png`,
      });
    }
  }
});

test("settings search metadata uses the available result width", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(
        `/tests/browser/settings/settings.html?section=general&theme=${theme}&lang=en&connections=1`,
      );
      await page.getByRole("button", { name: "Search settings", exact: true }).click();
      await page.getByRole("combobox", { name: "Search settings", exact: true }).fill("phone");
      // Results are one ranked list; each result title uses the available width on one line.
      const result = page
        .getByRole("listbox", { name: "Settings search results", exact: true })
        .getByRole("option")
        .filter({ hasText: "Phone" })
        .first();
      await expect(result).toBeVisible();
      const title = result.locator("[data-search-result-title]");
      const geometry = await title.evaluate((node) => ({
        height: node.getBoundingClientRect().height,
        lineHeight: Number.parseFloat(getComputedStyle(node).lineHeight),
      }));
      await page.screenshot({
        path: `temp/verification/settings-ux-20261113/final-search-${theme}-${width}.png`,
      });
      expect(geometry.height).toBeLessThanOrEqual(geometry.lineHeight + 1);
      await result.click();
      await expect(page.locator("#setting-connections-phone")).toBeVisible();
    }
  }
});

for (const { theme, width } of themeByWidth([390, 1280])) {
  test(`settings search geometry ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/settings/settings.html?section=general&theme=${theme}&lang=tr`);
    const search = page.locator(".settings-search");
    await expect(
      page.locator(
        width > 760
          ? ".bycoda-settings-navigation .settings-search"
          : ".settings-page-bar .settings-search",
      ),
    ).toBeVisible();
    await search.getByRole("button").first().click();
    const input = search.getByRole("combobox");
    await expect
      .poll(async () => (await input.locator("..").boundingBox())?.width ?? 0)
      .toBeGreaterThanOrEqual(160);
    await input.fill("zzzz-no-setting-matches");
    const empty = page.locator("p").filter({ hasText: /^Eşleşen ayar bulunamadı$/ });
    await expect(empty).toBeVisible();
    expect((await empty.boundingBox())!.width).toBeGreaterThan(120);
    expect((await empty.boundingBox())!.height).toBeLessThan(60);
    await input.press("Escape");
    await expect(empty).toHaveCount(0);
    await expect(search.getByRole("button").first()).toBeFocused();
  });
}

for (const { theme, width } of themeByWidth([390, 1280]))
  for (const lang of ["en", "tr"]) {
    test(`settings ownership ${theme} ${width} ${lang}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=${lang}`,
      );
      const messages = JSON.parse(readFileSync(`src/shared/i18n/locales/${lang}.json`, "utf8"));
      const names = Object.fromEntries(
        Object.entries({
          "chat-width": "Chat width",
          "code-word-wrap": "Word wrap",
          "git-generation-default": "Commit and pull request model",
          "project-worktrees": "Project worktrees",
          "mask-emails": "Mask account emails",
          "data-sharing-history": "Data sharing history",
          "file-access": "Files, projects and skills",
        }).map(([id, label]) => [id, messages[label] ?? label]),
      );
      const search = page.locator(".settings-search");
      const jump = async (id: string, section: string) => {
        await search.getByRole("button").first().click();
        const input = search.getByRole("combobox");
        await input.fill(names[id]);
        await expect(page.getByRole("option").first()).toContainText(names[id]);
        await input.press("Enter");
        // "chat" is an Appearance topic tab; the other sections are settings categories.
        const tab =
          section === "chat"
            ? page.locator(`.appearance-settings [role=tab][id$="-chat"]`)
            : page.locator(`[role=tab][id$="-${section}"]`);
        await expect(tab).toHaveAttribute("aria-selected", "true");
        await expect(page.locator(`#setting-${id}`)).toBeVisible();
      };
      await jump("chat-width", "chat");
      await expect(page.locator("#setting-git-generation-default")).toHaveCount(0);
      await expect(page.locator("#setting-code-word-wrap")).toBeVisible();
      await expect(page.locator("#setting-streaming-text-mode")).toBeVisible();
      const wrap = page.locator("#setting-code-word-wrap [role=switch]");
      await wrap.focus();
      const checked = await wrap.isChecked();
      await page.keyboard.press("Space");
      await expect(wrap).toBeChecked({ checked: !checked });
      await page.reload();
      await jump("code-word-wrap", "chat");
      await expect(wrap).toBeChecked({ checked: !checked });
      await jump("git-generation-default", "worktrees");
      await expect(page.locator("#setting-diff-view")).toBeVisible();
      await expect(page.locator("#setting-project-worktrees")).toBeHidden();
      await jump("project-worktrees", "worktrees");
      await expect(page.locator("#setting-project-worktrees")).toBeVisible();
      await jump("mask-emails", "groupLock");
      await jump("data-sharing-history", "groupLock");
      await expect(page.locator("#setting-data-sharing-history")).toHaveCount(1);
      expect(
        await page
          .locator(
            "#setting-anonymous-statistics, #setting-anonymous-token-totals, #setting-activity-sharing, #setting-diagnostic-logs, #setting-data-sharing-history",
          )
          .evaluateAll((rows) => rows.map((row) => row.id)),
      ).toEqual([
        "setting-anonymous-statistics",
        "setting-anonymous-token-totals",
        "setting-activity-sharing",
        "setting-diagnostic-logs",
        "setting-data-sharing-history",
      ]);
      await jump("file-access", "permissions");
      await expect(page.locator("#setting-file-access")).toBeVisible();
      const panel = page.locator("[role=tabpanel]");
      expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      await page.screenshot({
        path: test.info().outputPath(`privacy-${theme}-${width}-${lang}.png`),
      });
    });
  }
