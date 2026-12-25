import { expect, test } from "@playwright/test";
import { PANE_MATRIX, expectLayoutContracts, openPane } from "../support/uiLayoutAssertions";

test("Usage keeps all measured providers visible and loads session details in Projects", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 950 });
  await page.goto("/tests/browser/settings/settings.html?section=usage&activity=1&ledger&lang=en");
  const shares = page.locator(".usage-provider-shares");
  await expect(shares.locator(".usage-share-row")).toHaveCount(6);
  await expect(page.locator(".usage-provider-legend button")).toHaveCount(6);
  await page.locator(".usage-metric-tile").filter({ hasText: "Estimated cost" }).click();
  await expect(shares).toContainText("Unavailable");
  await page.locator(".usage-metric-tile").filter({ hasText: "Total tokens" }).click();
  await expect(shares).toContainText("Antigravity");
  await expect(shares).toContainText("OpenCode");
  expect(
    await page.locator(".usage-analytics").evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(2);
  await page.getByRole("tab", { name: "Projects", exact: true }).click();
  await expect(page.locator("[data-usage-session]").first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Active time" })).toHaveCount(0);
});

for (const [theme, width] of [
  ["dark", 1920],
  ["light", 390],
] as const) {
  test(`settings fill their panel and align cards ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    for (const section of [
      "general",
      "chat",
      "workspace",
      "notifications",
      "appearance",
      "connections",
      "providers",
      "terminal",
      "groupLock",
      // Inbox credentials retired into Integrations; "inbox" now redirects there.
      "integrations",
      "mcp",
      "keybindings",
      "worktrees",
      "skills",
      "archive",
      "usage",
    ]) {
      await page.goto(
        `/tests/browser/settings/settings.html?section=${section}&theme=${theme}&lang=en&terminal=normal`,
      );
      const form = page.locator(`[data-settings-section="${section}"]`);
      await expect(form).toBeVisible();
      // 1000px of content plus the two 32px gutters at the default scale.
      const expectedCap = 66.5 * 16;
      await expect
        .poll(() => form.evaluate((node) => Number.parseFloat(getComputedStyle(node).maxWidth)), {
          message: section,
        })
        .toBe(expectedCap);
      const dimensions = await form.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        const parent = node.parentElement!.getBoundingClientRect();
        const cap = Number.parseFloat(getComputedStyle(node).maxWidth);
        return {
          width: node.clientWidth,
          parent: node.parentElement!.clientWidth,
          scroll: node.scrollWidth,
          cap: Number.isFinite(cap) ? cap : Infinity,
          leading: bounds.left - parent.left,
          trailing: parent.right - bounds.right,
        };
      });
      expect(dimensions.cap, section).toBe(expectedCap);
      expect(dimensions.width, section).toBeGreaterThan(
        Math.min(dimensions.parent, dimensions.cap) * 0.95,
      );
      expect(dimensions.width, section).toBeLessThanOrEqual(dimensions.cap + 1);
      // Once capped the column centres in the panel (the scroller's stable gutter allows a few px).
      if (dimensions.parent - dimensions.width > 40)
        expect(Math.abs(dimensions.leading - dimensions.trailing), section).toBeLessThanOrEqual(20);
      expect(dimensions.scroll, section).toBeLessThanOrEqual(dimensions.width + 1);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        section,
      ).toBe(true);
      const cards = await form
        .locator(
          ":is(.general-settings, .chat-settings, .workspace-settings, .notification-alert-settings) > .settings-group > .settings-group-content, .usage-account",
        )
        .evaluateAll((nodes) =>
          nodes.map((node) => {
            const b = node.getBoundingClientRect();
            return { top: b.top, height: b.height };
          }),
        );
      for (const card of cards)
        for (const peer of cards)
          if (section !== "general" && Math.abs(card.top - peer.top) < 2)
            expect(Math.abs(card.height - peer.height), section).toBeLessThan(2);
      if (section === "notifications") {
        // Topics stack in one readable column; project exceptions are a separate collection below.
        const grid = form.locator(".notification-alert-settings");
        expect(
          await grid.evaluate(
            (node) => getComputedStyle(node).gridTemplateColumns.split(" ").length,
          ),
        ).toBe(1);
      }
      if (section === "chat") {
        const templates = form.getByRole("region", { name: "Prompt templates", exact: true });
        await templates.scrollIntoViewIfNeeded();
        await expect(
          templates.getByRole("button", { name: "Add template", exact: true }),
        ).toBeVisible();
        await templates.getByRole("button", { name: "How to use templates", exact: true }).click();
        const templateHelp = page.getByRole("dialog", {
          name: "How to use templates",
          exact: true,
        });
        await expect(templateHelp).toContainText("Name and text are required.");
        const helpBounds = (await templateHelp.boundingBox())!;
        expect(helpBounds.x).toBeGreaterThanOrEqual(0);
        expect(helpBounds.x + helpBounds.width).toBeLessThanOrEqual(width);
        await page.keyboard.press("Escape");
        await page.screenshot({
          path: `temp/verification/2026-10-18-settings-layout/templates-${theme}-${width}.png`,
        });
        await page.locator("[data-settings-scroller]").evaluate((node) => {
          node.scrollTop = 0;
        });
      }
      if (["general", "chat", "notifications"].includes(section))
        await page.screenshot({
          path: `temp/verification/2026-10-18-settings-layout/${section}-${theme}-${width}.png`,
        });
    }
    // "Usage & limits" is one page: budgets live under its Limits view.
    const limits = page.getByRole("tab", { name: "Limits", exact: true });
    await limits.click();
    await expect(limits).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("heading", { name: "Usage budgets", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add budget", exact: true })).toBeVisible();
    await page.screenshot({
      path: `temp/verification/2026-10-18-settings-layout/limits-${theme}-${width}.png`,
    });
    expect(errors).toEqual([]);
  });
}

test("Turkish policies and usage limits remain usable at intermediate widths", async ({ page }) => {
  for (const width of [1280, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/settings/settings.html?section=policies&theme=dark&lang=tr");
    await expect(
      page
        .getByRole("region", { name: "Yasal belgeler", exact: true })
        .getByRole("button", { name: "Aç: Gizlilik politikası", exact: true }),
    ).toBeVisible();
    const categoryPicker = page.locator(".bycoda-settings-category-picker");
    if (await categoryPicker.isVisible()) {
      await categoryPicker.getByRole("button").click();
      await page.getByRole("option", { name: "Kullanım ve sınırlar", exact: true }).click();
    } else {
      await page
        .locator(".bycoda-settings-categories")
        .getByRole("tab", { name: "Kullanım ve sınırlar", exact: true })
        .click();
    }
    await page.getByRole("tab", { name: "Sınırlar", exact: true }).click();
    await expect(page.getByRole("button", { name: "Bütçe ekle", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `temp/verification/2026-10-18-settings-layout/limits-tr-${width}.png`,
    });
  }
});

// Rows stack under 560px of topic width (the shared settings row rule), so the single line is held
// at the first viewport that leaves the topic wider than that.
test("keybinding rows keep command and key on one line at 1024px", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto("/tests/browser/settings/settings.html?section=keybindings&theme=light&lang=en");
  const rows = page.locator('[data-settings-section="keybindings"] .settings-row');
  await expect(rows.first()).toBeVisible();
  const sampled = await rows.evaluateAll((nodes) =>
    nodes.slice(0, 12).map((node) => {
      const label = node.querySelector(".settings-row-label")!.getBoundingClientRect();
      const control = node.querySelector(".settings-row-control")!.getBoundingClientRect();
      return {
        sameLine: control.top < label.bottom - 1,
        height: node.getBoundingClientRect().height,
      };
    }),
  );
  expect(sampled.length).toBeGreaterThan(5);
  for (const row of sampled) expect(row.sameLine).toBe(true);
});

test("a wide row preview keeps its height when the row stacks at 800px", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  // The preview shows only while the crew is on, and it is off by default.
  await page.addInitScript(() => localStorage.setItem("bycoda.crewSceneEnabled", "1"));
  await page.goto("/tests/browser/settings/settings.html?section=appearance&theme=dark&lang=en");
  await page.getByRole("tab", { name: "Motion", exact: true }).click();
  const slot = page.locator("#setting-crew-theme > .settings-row-feedback");
  const stage = page.locator("#setting-crew-theme .crew-stage-card");
  const picker = page.locator("#setting-crew-theme > .settings-row-control");
  await expect(stage).toBeVisible();
  const [slotBox, stageBox, pickerBox] = await Promise.all([
    slot.boundingBox(),
    stage.boundingBox(),
    picker.boundingBox(),
  ]);
  // The feedback slot holds its whole preview, and the picker starts below it (no overlap).
  expect(slotBox!.height).toBeGreaterThanOrEqual(stageBox!.height - 1);
  expect(pickerBox!.y).toBeGreaterThanOrEqual(stageBox!.y + stageBox!.height - 1);
});

// Runtime layout contracts for settings pages inside a real 320 px pane (the scroller becomes the
// pane; the window stays 800 or 1280 px wide). Turkish has the longest labels, so it runs too.
const PANE_SECTIONS = [
  "general",
  "chat",
  "notifications",
  "appearance",
  "providers",
  "keybindings",
  "usage",
] as const;
for (const { theme, width } of PANE_MATRIX)
  for (const lang of ["en", "tr"])
    test(`settings pages keep their layout contracts in a 320px pane ${theme} ${width} ${lang}`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      for (const section of PANE_SECTIONS) {
        await page.goto(
          `/tests/browser/settings/settings.html?section=${section}&theme=${theme}&lang=${lang}&terminal=normal`,
        );
        await expect(page.locator(`[data-settings-section="${section}"]`)).toBeVisible();
        await openPane(page, { theme, width, pane: "[data-settings-scroller]" });
        await expectLayoutContracts(page, {
          surface: `settings ${section} page (320px pane, ${lang})`,
          root: `[data-settings-section="${section}"]`,
          allow: {
            overflow: [
              {
                selector: "pre, code, table, [data-terminal-host], .cm-scroller",
                reason: "Code, table and terminal hosts scroll horizontally inside themselves.",
              },
            ],
            gap: [
              {
                selector: ".bycoda-arc-segmented",
                reason:
                  "Segmented options sit in one inset track with a deliberate 2px separation.",
              },
              {
                selector: "[role=tablist]",
                reason: "Tabs in one strip sit 1px apart by design.",
              },
            ],
          },
        });
      }
    });

// Fractional widths: a settings row wraps its control below the label when label and control no
// longer fit side by side, and sits inline above that. Sweep half-pixel widths and demand a single
// transition (no flicker between layouts).
test("settings rows switch from stacked to inline once, at the topic-width threshold", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/tests/browser/settings/settings.html?section=keybindings&theme=light&lang=en");
  const rows = page.locator('[data-settings-section="keybindings"] .settings-row');
  await expect(rows.first()).toBeVisible();
  // CSS layout updates synchronously when read. Keep the sweep inside the browser.
  const samples = await rows.first().evaluate((row) => {
    const pane = row.closest<HTMLElement>("[data-settings-scroller]")!;
    const topic = row.parentElement!;
    const label = row.querySelector(".settings-row-label")!;
    const control = row.querySelector(".settings-row-control")!;
    pane.style.boxSizing = "border-box";
    pane.style.flex = "none";
    const samples: { topic: number; inline: boolean }[] = [];
    for (let paneWidth = 300; paneWidth <= 760; paneWidth += 0.5) {
      const width = `${paneWidth}px`;
      pane.style.width = width;
      pane.style.minWidth = width;
      pane.style.maxWidth = width;
      samples.push({
        topic: topic.clientWidth,
        inline: control.getBoundingClientRect().top < label.getBoundingClientRect().bottom - 1,
      });
    }
    return samples;
  });
  const transitions = samples.filter(
    (sample, index) => index && sample.inline !== samples[index - 1].inline,
  );
  expect(transitions, "stacked -> inline happens exactly once while the pane widens").toHaveLength(
    1,
  );
  expect(samples[0].inline, "narrowest sample is stacked").toBe(false);
  expect(samples.at(-1)!.inline, "widest sample is inline").toBe(true);
  // The control wraps only when it no longer fits, never at a comfortable width.
  expect(transitions[0].topic).toBeLessThan(560);
});
