import { expect, test, type Page } from "@playwright/test";
import { scrollToAsReader } from "../support/readerScroll";
import { themeByWidth } from "../support/uiLayoutAssertions";

/** Wait for opening and closing motion; a running spinner never finishes, so it is left out. */
const settled = (page: Page) =>
  page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== "running" ||
          animation.effect?.getComputedTiming().iterations === Infinity,
      ),
  );

for (const { theme, width } of themeByWidth([320, 800, 1280]))
  test(`code terminal action and result ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/tests/browser/chat/transcript.html?code-terminal");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const play = page.getByRole("button", { name: "Run in terminal", exact: true });
    await expect(play).toHaveCount(1);
    await expect(play).toBeVisible();
    const copy = page.getByRole("button", { name: "Copy code", exact: true }).first();
    const playBox = await play.boundingBox();
    const copyBox = await copy.boundingBox();
    expect(playBox!.x + playBox!.width).toBeLessThan(copyBox!.x);
    await page.screenshot({
      path: `temp/verification/code-terminal-1114/${theme}-${width}-action.png`,
    });
    await play.click();
    const dialog = page.getByRole("dialog", { name: "Run in terminal" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Running command", { exact: true })).toBeVisible();
    await page.waitForFunction(
      () =>
        (window as unknown as { codeTerminalLaunches: unknown[] }).codeTerminalLaunches.length ===
        1,
    );
    await dialog.getByRole("checkbox", { name: "Add result to chat when finished" }).check();
    await settled(page);
    await page.screenshot({
      path: `temp/verification/code-terminal-1114/${theme}-${width}-running.png`,
    });
    await page.evaluate(() =>
      (window as unknown as { finishCodeTerminal(): Promise<void> }).finishCodeTerminal(),
    );
    await expect(dialog.getByText("Command exited with code 7", { exact: true })).toBeVisible();
    await expect(
      dialog.getByText("Result added to chat. Review and send when ready.", { exact: true }),
    ).toBeVisible();
    await expect(dialog.getByText("Terminal closed · Exit code: 7")).toBeVisible();
    await settled(page);
    await page.screenshot({
      path: `temp/verification/code-terminal-1114/${theme}-${width}-result.png`,
    });
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
    await expect(page.getByRole("textbox", { name: "Chat draft" })).toHaveValue(
      "Keep my existing draft. [quote1] ",
    );
    for (const [name, kind] of [
      [/Write-Output.*exit 7/, "draft"],
      [/pnpm test.*exit 1/, "sent"],
    ] as const) {
      const block = page.getByRole("button", { name }).last();
      await expect(block).toBeVisible();
      if (kind === "sent") await scrollToAsReader(page, block);
      await settled(page);
      await page.screenshot({
        path: `temp/verification/code-terminal-1114/${theme}-${width}-${kind}-block.png`,
      });
      await block.click();
      const details = page.getByRole("dialog", { name: "Terminal result" });
      await expect(details.getByRole("button", { name: "Copy output", exact: true })).toBeVisible();
      await settled(page);
      await page.screenshot({
        path: `temp/verification/code-terminal-1114/${theme}-${width}-${kind}-details.png`,
      });
      await page.keyboard.press("Escape");
      await expect(details).toBeHidden();
      await expect(block).toBeFocused();
    }
    // A long command gives way; the exit stays inside its pill at every width.
    const sent = page.getByRole("button", { name: /pnpm test.*exit 1/ });
    await expect(sent).toHaveCount(2);
    for (const pill of await sent.all()) {
      const pillBox = (await pill.boundingBox())!;
      const exitBox = (await pill.getByText("exit 1", { exact: true }).boundingBox())!;
      expect(exitBox.x + exitBox.width).toBeLessThanOrEqual(pillBox.x + pillBox.width);
      expect(pillBox.x + pillBox.width).toBeLessThanOrEqual(width);
    }
    const inline = sent.first();
    await inline.scrollIntoViewIfNeeded();
    await settled(page);
    await page.screenshot({
      path: `temp/verification/code-terminal-1114/${theme}-${width}-sent-inline.png`,
    });
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { codeTerminalLaunches: unknown[] }).codeTerminalLaunches.length,
      ),
    ).toBe(1);
  });

for (const { theme, width } of themeByWidth([320, 800, 1280]))
  test(`code terminal stop ${theme} ${width}`, async ({ page }) => {
    const shot = (name: string) =>
      page.screenshot({
        path: `temp/verification/code-terminal-1114/${theme}-${width}-stop-${name}.png`,
      });
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/tests/browser/chat/transcript.html?code-terminal");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await page.getByRole("button", { name: "Run in terminal", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Run in terminal" });
    await page.waitForFunction(
      () =>
        (window as unknown as { codeTerminalLaunches: unknown[] }).codeTerminalLaunches.length ===
        1,
    );
    await dialog.getByRole("checkbox", { name: "Add result to chat when finished" }).uncheck();
    await settled(page);
    await shot("running");
    await dialog.getByRole("button", { name: "Stop", exact: true }).click();
    const add = dialog.getByRole("button", { name: "Add result to chat", exact: true });
    await expect(add).toBeVisible();
    await expect(dialog.getByText("Command status unknown", { exact: true })).toBeVisible();
    await settled(page);
    await shot("stopped");
    await add.click();
    await expect(add).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
    await expect(page.getByRole("textbox", { name: "Chat draft" })).toHaveValue(
      "Keep my existing draft. [quote1] ",
    );
  });

for (const { theme, width } of themeByWidth([320, 800, 1280]))
  test(`terminal result states ${theme} ${width}`, async ({ page }) => {
    const shot = (name: string) =>
      page.screenshot({
        path: `temp/verification/code-terminal-1114/${theme}-${width}-states-${name}.png`,
      });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text: string) =>
            void ((window as unknown as { copiedText: string }).copiedText = text),
        },
      });
    });
    const copied = () =>
      page.evaluate(() => (window as unknown as { copiedText: string }).copiedText);
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/tests/browser/chat/transcript.html?code-terminal=states");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const details = page.getByRole("dialog", { name: "Terminal result" });
    for (const [name, command, exit, folder] of [
      ["passed", "pnpm lint", "0", "C:/fixture/project"],
      ["stopped", "pnpm watch", "130", "C:/fixture/project"],
      ["unknown", "pnpm build", "Unknown", "Unknown"],
    ]) {
      const pill = page.getByRole("button", { name: new RegExp(command) });
      await expect(pill.getByText(command, { exact: true })).toHaveCSS(
        "text-decoration-line",
        "underline",
      );
      await pill.click();
      for (const [term, value] of [
        ["Exit code", exit],
        ["Folder", folder],
      ])
        await expect(
          details.locator("dt", { hasText: term }).locator("xpath=following-sibling::dd"),
        ).toHaveText(value);
      await details.getByRole("button", { name: "Copy command", exact: true }).click();
      await expect.poll(copied).toBe(command);
      await expect(details.getByRole("button", { name: "Copy output", exact: true })).toHaveCount(
        name === "unknown" ? 0 : 1,
      );
      await settled(page);
      await shot(name);
      await page.keyboard.press("Escape");
      await expect(details).toBeHidden();
    }

    // The real draft editor: the chip looks clickable and opens by mouse and keyboard.
    const chip = page.locator('[data-inline-reference="terminal"]');
    await expect(chip).toHaveAccessibleName(/^Open pnpm test/);
    await page.mouse.move(0, 0);
    await settled(page);
    await shot("draft");
    await chip.click();
    await expect(details).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(details).toBeHidden();
    await chip.focus();
    await page.keyboard.press("Enter");
    await expect(details).toBeVisible();
    await settled(page);
    await shot("draft-details");
    await page.keyboard.press("Escape");
    await expect(details).toBeHidden();

    // Sent from the composer, then copied: the command's name, never a marker.
    await page.locator(".cm-content").focus();
    await page.keyboard.press("Enter");
    await expect(chip).toHaveCount(0);
    await expect(page.getByRole("button", { name: /pnpm test.*exit 1/ })).toBeVisible();
    await page.getByRole("button", { name: "Copy message", exact: true }).last().focus();
    await page.keyboard.press("Enter");
    await expect.poll(copied).toMatch(/^Why does pnpm test.* fail\?$/);
    // The hidden, emptied field keeps its first text as an HTML default; nothing shows or reads it.
    const marker = page.getByText(/\[quote\d+\]|bycoda-citation:/);
    await expect(marker.filter({ visible: true })).toHaveCount(0);
    for (const field of await marker.all()) await expect(field).toHaveValue("");
    await settled(page);
    await shot("sent");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
  });

for (const { theme, width } of themeByWidth([800, 1280]))
  test(`tool wrap selected indicator ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/tests/browser/chat/transcript.html?artifacts", {
      waitUntil: "domcontentloaded",
    });
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    // Running work stays folded behind its header until the reader opens it.
    await page.locator('summary[aria-label^="Show the steps for"]').first().click();
    await page.locator('summary[aria-label^="Show output for"]').click();
    const wrap = page.getByRole("button", { name: "Wrap lines" });
    await expect(wrap).toBeVisible();
    if ((await wrap.getAttribute("aria-pressed")) !== "true") await wrap.click();
    await expect(wrap).toHaveAttribute("aria-pressed", "true");
    await expect(wrap).toHaveAttribute("data-selection-indicator", "dot");
    await page.mouse.move(0, 0);
    for (const state of ["rest", "hover", "focus"] as const) {
      if (state === "hover") await wrap.hover();
      if (state === "focus") {
        await page.keyboard.press("Tab");
        await wrap.focus();
      }
      const actual = await wrap.evaluate((element) => {
        const s = getComputedStyle(element);
        const dot = getComputedStyle(element, "::after");
        const probe = document.createElement("span");
        probe.style.background = "var(--ui-tone-accent-fg)";
        element.appendChild(probe);
        const accent = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return {
          background: s.backgroundColor,
          border: s.borderTopColor,
          dot: dot.backgroundColor,
          dotWidth: dot.width,
          dotHeight: dot.height,
          accent,
        };
      });
      expect(["rgba(0, 0, 0, 0)", "oklab(0 0 0 / 0)"]).toContain(actual.background);
      expect(["rgba(0, 0, 0, 0)", "oklab(0 0 0 / 0)"]).toContain(actual.border);
      expect(actual.dot).toBe(actual.accent);
      expect(actual.dotWidth).toBe("4px");
      expect(actual.dotHeight).toBe("4px");
      await page.screenshot({
        animations: "disabled",
        path: `temp/verification/feature-controls/tool-wrap-${state}-${theme}-${width}.png`,
      });
    }
  });

for (const { theme, width } of [...themeByWidth([800, 1280]), ...themeByWidth([800, 1280], "dark")])
  test(`failed command output shares its first line with the actions ${theme} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/tests/browser/chat/transcript.html?chat-layout&background-work-states");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await page.locator('summary[aria-label^="Show the steps for"]').first().click();
    const failure = page.locator('summary[aria-label^="Show error details for"]');
    await expect(failure).toHaveAttribute("aria-expanded", "false");
    const card = page.locator("[data-tool-inspection]");
    await expect(card).toHaveCount(0);

    // Collapsed failure preview aligns with the summary label inset (not flush left) and keeps bottom air.
    const failedRow = failure.locator(
      "xpath=ancestor::div[contains(@class,'transcript-tool-row')]",
    );
    const collapsedError = failedRow.locator("p").first();
    await expect(collapsedError).toBeVisible();
    const collapsedMetrics = await failedRow.evaluate((row) => {
      const summary = row.querySelector("summary")!;
      const error = row.querySelector("p")!;
      const summaryStyle = getComputedStyle(summary);
      const errorStyle = getComputedStyle(error);
      return {
        summaryInset: parseFloat(summaryStyle.paddingInlineStart),
        errorInset: parseFloat(errorStyle.paddingInlineStart),
        errorBottom: parseFloat(errorStyle.paddingBlockEnd),
      };
    });
    expect(collapsedMetrics.errorInset).toBeGreaterThanOrEqual(collapsedMetrics.summaryInset);
    expect(collapsedMetrics.errorBottom).toBeGreaterThanOrEqual(4);
    await failedRow
      .locator("xpath=ancestor::div[contains(@class,'transcript-activity-group')]")
      .screenshot({
        path: `temp/verification/command-output/failed-command-collapsed-${theme}-${width}.png`,
      });

    await failure.click();
    await expect(card).toHaveAttribute("data-surface-tone", "danger");
    const output = card.locator("pre");
    await expect(output).toHaveText("Command result 1: readable-output-marker");
    const actions = card.getByRole("toolbar", { name: "Output actions" });
    await expect(actions.getByRole("button", { name: "Copy" })).toBeVisible();
    await expect(actions.getByRole("button", { name: "Wrap lines" })).toBeVisible();

    const cardBox = (await card.boundingBox())!;
    const textBox = (await output.boundingBox())!;
    const actionBox = (await actions.boundingBox())!;
    expect(textBox.y).toBeLessThan(actionBox.y + actionBox.height);
    expect(textBox.x + textBox.width).toBeLessThanOrEqual(actionBox.x);
    // Symmetric top/bottom balance inside the single-line inspection card.
    const actionTopGap = actionBox.y - cardBox.y;
    const actionBottomGap = cardBox.y + cardBox.height - (actionBox.y + actionBox.height);
    expect(Math.abs(actionTopGap - actionBottomGap)).toBeLessThanOrEqual(2);
    await card.locator("xpath=ancestor::div[contains(@class,'transcript-tool-row')]").screenshot({
      path: `temp/verification/command-output/failed-command-${theme}-${width}.png`,
    });
  });

for (const { theme, width } of themeByWidth([800, 1280]))
  test(`tool output keyboard focus ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/tests/browser/chat/transcript.html?artifacts", {
      waitUntil: "domcontentloaded",
    });
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    // Running work stays folded behind its header until the reader opens it.
    await page.locator('summary[aria-label^="Show the steps for"]').first().click();
    await page.locator('summary[aria-label^="Show output for"]').click();
    const output = page.locator("[data-tool-inspection] pre[tabindex='0']").last();
    await expect(output).toContainText("output-marker");
    await page.keyboard.press("Tab");
    await output.focus();
    // Focus styles can transition in; poll until the settled computed outline matches the token.
    // Late highlighting can replace the output, so each poll focuses the current element.
    const readOutline = () =>
      output.evaluate((node) => {
        if (document.activeElement !== node) (node as HTMLElement).focus();
        const s = getComputedStyle(node);
        const probe = document.createElement("span");
        probe.style.outline = "1px solid var(--ui-focus-ring-color)";
        node.appendChild(probe);
        const expected = getComputedStyle(probe).outlineColor;
        probe.remove();
        return {
          width: s.outlineWidth,
          offset: s.outlineOffset,
          color: s.outlineColor,
          expected,
        };
      });
    await expect
      .poll(async () => {
        const outline = await readOutline();
        return {
          ...outline,
          expected: outline.color === outline.expected ? "match" : outline.expected,
        };
      })
      .toEqual({ width: "1px", offset: "-1px", color: expect.anything(), expected: "match" });
    await page.screenshot({
      animations: "disabled",
      path: `temp/verification/feature-controls/tool-output-focus-${theme}-${width}.png`,
    });
  });

test("composer activity scrolls back to its first running row", async ({ page }, info) => {
  await page.goto(
    "/tests/browser/chat/transcript.html?chat-layout&background-work&dock-in-notices",
  );
  const notices = page.locator("[data-composer-notices]");
  const dock = notices.getByRole("region", { name: "Turn activity", exact: true });
  await dock.locator("button[data-dock-toggle]").click();
  const first = dock.locator('[data-dock-agent="layout-command-9"]');
  const last = dock.locator("[data-dock-agent]").last();
  const list = dock.locator(".activity-dock-list");
  await expect(first).toBeInViewport({ ratio: 1 });
  // The glass dock never runs past the stack's scroll clip: its blur would sample the
  // composer edge below and flicker as a light band. The rows scroll inside the dock.
  const fit = await notices.evaluate((node) => {
    const dockBox = node.querySelector("[data-activity-dock]")!.getBoundingClientRect();
    const listNode = node.querySelector(".activity-dock-list")!;
    return {
      dockInsideStack: dockBox.bottom <= node.getBoundingClientRect().bottom + 0.5,
      listScrolls: listNode.scrollHeight > listNode.clientHeight + 1,
    };
  });
  expect(fit).toEqual({ dockInsideStack: true, listScrolls: true });
  await list.evaluate((node) => (node.scrollTop = 100));
  await expect(first).not.toBeInViewport();
  const box = (await list.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -1000);
  await expect(first).toBeInViewport({ ratio: 1, timeout: 3000 });
  await page.mouse.wheel(0, 5000);
  await expect(last).toBeInViewport({ ratio: 1 });
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 800 });
      await list.evaluate((node) => (node.scrollTop = 0));
      await expect(first).toBeInViewport({ ratio: 1 });
      await notices.screenshot({
        path: `temp/verification/activity-dock-scroll/${info.project.name}-${theme}-${width}.png`,
      });
    }
  }
});

test("a narrow dock keeps its list toggle beside the status when both fit", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 440, height: 800 });
  await page.goto("/tests/browser/chat/transcript.html?chat-layout&background-work");
  // The fixture's long status and Stop all cannot share a row with the toggle at this width.
  await page.addStyleTag({ content: "[data-dock-stop-all] { display: none; }" });
  const dock = page.getByRole("region", { name: "Turn activity", exact: true });
  const toggle = dock.locator("button[data-dock-toggle]");
  await expect(toggle).toBeVisible();
  expect((await dock.boundingBox())!.width).toBeLessThanOrEqual(28 * 16);
  const toggleBox = (await toggle.boundingBox())!;
  const summaryBox = (await dock.locator(".activity-dock-summary").boundingBox())!;
  expect(
    Math.abs(toggleBox.y + toggleBox.height / 2 - (summaryBox.y + summaryBox.height / 2)),
  ).toBeLessThan(6);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("background commands stay on one line with a single status mark", async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/chat/transcript.html?chat-layout&background-work");
  const dock = page.getByRole("region", { name: "Turn activity", exact: true });
  await dock.locator("button[data-dock-toggle]").click();
  const rows = dock.locator("[data-dock-agent]");
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toHaveAttribute("data-dock-agent", "layout-command-9");
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [390, 800, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const geometry = await dock.evaluate((node) => {
        const list = node.querySelector(".activity-dock-list")!;
        const rows = [...node.querySelectorAll<HTMLElement>("[data-dock-agent]")];
        return {
          fits: list.scrollWidth <= list.clientWidth,
          titles: rows.every((row) => {
            const title = row.querySelector<HTMLElement>("[data-dock-agent-title]")!;
            const style = getComputedStyle(title);
            return (
              title.textContent?.startsWith("cd ") &&
              title.clientWidth > 0 &&
              style.whiteSpace === "nowrap" &&
              style.textOverflow === "ellipsis"
            );
          }),
          singleStatus: rows.every(
            (row) =>
              row.querySelectorAll("[data-dock-agent-lead]").length === 1 &&
              row.querySelectorAll("[data-dock-agent-status]").length === 1,
          ),
          separated: rows
            .slice(1)
            .every(
              (row, i) => row.getBoundingClientRect().top >= rows[i].getBoundingClientRect().bottom,
            ),
          // Rows are separated by spacing, not rules: the list has no frame.
          frame: getComputedStyle(rows[1].parentElement!).borderTopWidth,
        };
      });
      expect(geometry).toEqual({
        fits: true,
        titles: true,
        singleStatus: true,
        separated: true,
        frame: "0px",
      });
      await expect(
        dock.getByRole("button", { name: "Stop all background work", exact: true }),
      ).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      if (width !== 390) {
        await dock.screenshot({ path: info.outputPath(`background-work-${theme}-${width}.png`) });
      }
    }
  }
  await rows.first().focus();
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dock.getByRole("button", { name: /^Stop cd / })).toBeFocused();
});

test("the activity dock identifies all command outcomes and opens their details", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/chat/transcript.html?chat-layout&background-work-states");
  const dock = page.getByRole("region", { name: "Turn activity", exact: true });
  await dock.locator("button[data-dock-toggle]").click();
  const sheet = page.getByRole("dialog", { name: "Command details", exact: true });
  const states = [
    ["done", "Done", "svg.lucide-check"],
    ["failed", "Failed", "svg.lucide-x"],
    ["stopped", "Stopped by you", "svg.lucide-square"],
    ["interrupted", "Interrupted", "svg.lucide-circle-alert"],
    ["running", "Running", null],
  ] as const;
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [320, 800, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [state, label] of states) {
        const row = dock.locator(`[data-dock-agent-state="${state}"]`);
        await expect(row).toHaveAccessibleName(new RegExp(`, ${label}$`));
        await expect(row.locator("[data-dock-agent-title]")).toHaveCSS("white-space", "nowrap");
        const status = row.locator("[data-dock-agent-status]");
        await expect(status).toHaveText(label);
      }
      if (width !== 320) {
        await dock.screenshot({ path: info.outputPath(`command-states-${theme}-${width}.png`) });
      }
    }
  }
  for (const [state, label, icon] of states) {
    const row = dock.locator(`[data-dock-agent-state="${state}"]`);
    const lead = row.locator("[data-dock-agent-lead]");
    await expect(lead.locator(":scope > *")).toHaveCount(1);
    await expect(lead.locator("svg.lucide-terminal")).toBeVisible();
    if (icon) await expect(row.locator("[data-dock-agent-status]").locator(icon)).toBeVisible();
    await row.click();
    await expect(sheet.locator("[data-subagent-state]")).toContainText(label);
    await expect(sheet.getByText(/readable-output-marker/)).toBeVisible();
    await sheet.getByRole("button", { name: "Close command panel", exact: true }).click();
    await expect(sheet).toBeHidden();
  }
});

for (const layout of ["chat", "full"] as const) {
  test(`${layout} layout keeps short user messages compact and right aligned`, async ({
    page,
  }, info) => {
    await page.goto(
      `/tests/browser/chat/transcript.html?message-bubbles${layout === "full" ? "&full-width" : ""}`,
    );
    const short = page.locator('[data-prompt-anchor="short-user"] .user-message-bubble');
    const long = page.locator('[data-prompt-anchor="long-user"] .user-message-bubble');
    const draft = page.locator('[data-prompt-anchor="draft-user"] .user-message-bubble');
    await expect(short).toBeVisible();
    for (const width of [390, 1440]) {
      // Tall enough for every bubble: a transcript that scrolls would move the hovered one away.
      await page.setViewportSize({ width, height: 1400 });
      for (const theme of ["dark", "light"]) {
        await page.evaluate(
          (light) => document.documentElement.classList.toggle("theme-light", light),
          theme === "light",
        );
        const shortBox = (await short.boundingBox())!;
        const longBox = (await long.boundingBox())!;
        const row = (await page.locator('[data-prompt-anchor="short-user"]').boundingBox())!;
        expect(shortBox.width).toBeLessThan(130);
        await short.hover();
        const actions = page.locator('[data-prompt-anchor="short-user"] .user-message-actions');
        await expect(actions).toHaveCSS("opacity", "1");
        const geometry = await actions.evaluate((node) => {
          const bounds = node.getBoundingClientRect();
          const children = [...node.children].map((child) => child.getBoundingClientRect());
          return {
            left: bounds.left,
            right: bounds.right,
            oneLine: children.every(
              (child) => child.top < children[0].bottom && child.bottom > children[0].top,
            ),
          };
        });
        expect(geometry.oneLine).toBe(true);
        expect(geometry.left).toBeGreaterThanOrEqual(row.x);
        expect(geometry.right).toBeLessThanOrEqual(row.x + row.width);
        expect(shortBox.x + shortBox.width).toBeCloseTo(row.x + row.width - 16, 0);
        expect(longBox.x + longBox.width).toBeCloseTo(shortBox.x + shortBox.width, 0);
        expect(longBox.width).toBeGreaterThan(shortBox.width);
        // The bubble uses the pane between its 32px leading and 16px trailing insets.
        expect(longBox.x - row.x).toBeGreaterThanOrEqual(32);
        if (layout === "chat") expect(longBox.width).toBeLessThanOrEqual(36 * 16);
        // One bubble shape for every message length; a draft differs by fill.
        await expect(short).toHaveCSS("border-radius", "12px");
        await expect(long).toHaveCSS("border-radius", "12px");
        const fill = (locator: typeof short) =>
          locator.evaluate((node) => getComputedStyle(node).backgroundColor);
        expect(await fill(short)).not.toBe("rgba(0, 0, 0, 0)");
        expect(await fill(draft)).not.toBe(await fill(short));
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
      }
    }
    await page.screenshot({ path: info.outputPath(`${layout}-message-bubbles.png`) });
  });
}

test("an agent's draft offers remove and send on one row", async ({ page }, info) => {
  await page.goto("/tests/browser/chat/transcript.html?message-bubbles");
  // The delivery row sits under the bubble, inside the same turn row.
  const draft = page.locator('[data-prompt-anchor="agent-draft"]');
  const actions = [
    draft.getByRole("button", { name: "Remove draft", exact: true }),
    draft.getByRole("button", { name: "Send draft", exact: true }),
  ];
  for (const width of [800, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["dark", "light"]) {
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      const bubble = (await draft.boundingBox())!;
      const boxes = await Promise.all(actions.map(async (action) => (await action.boundingBox())!));
      for (const box of boxes) {
        expect(box.y).toBeCloseTo(boxes[0].y, 0);
        expect(box.x).toBeGreaterThanOrEqual(bubble.x);
        expect(box.x + box.width).toBeLessThanOrEqual(bubble.x + bubble.width);
      }
      expect(boxes[0].x).toBeLessThan(boxes[1].x);
      await draft.screenshot({ path: info.outputPath(`draft-actions-${width}-${theme}.png`) });
    }
  }
  await actions[0].focus();
  await page.keyboard.press("Tab");
  await expect(actions[1]).toBeFocused();
});

test("chat messages, attachment references and running work keep a readable hierarchy", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/chat/transcript.html?chat-layout");
  const bubble = page.locator(".user-message-bubble");
  // Attachments sit above the bubble, in the same turn row.
  const turn = page.locator(".user-message-row").filter({
    has: page.locator('[data-attachment-chip="image"]'),
  });
  const group = page.locator(".transcript-activity-group").last();
  const dock = page.getByRole("region", { name: "Turn activity", exact: true });
  await expect(bubble).toBeVisible();
  await expect(turn.locator('[data-attachment-chip="image"]')).toHaveCount(7);
  await expect(page.locator(".agent-transcript")).not.toContainText(/working for/i);
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await bubble.scrollIntoViewIfNeeded();
      expect(await bubble.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      const image = turn.locator('[data-attachment-chip="image"] button').first();
      expect((await image.boundingBox())!.width).toBeGreaterThanOrEqual(56);
      const rail = turn.getByRole("group", { name: "Attachments", exact: true });
      const thumbnailTops = await rail
        .locator('[data-attachment-chip="image"]')
        .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().top));
      // The thumbnails wrap into rows instead of scrolling sideways; every card stays inside the rail.
      expect(thumbnailTops.length).toBe(7);
      expect(await rail.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      const card = rail.locator('[data-attachment-chip="image"]').first();
      // Compact image cards contain only a thumbnail. File identity remains on
      // the preview action and tooltip; size sits beside the copied text token.
      await expect(image).toHaveAccessibleName("Open screenshot-1.png full screen");
      // The transcript re-follows its tail after a script-driven scroll; a reader's wheel stays put.
      await scrollToAsReader(page, image);
      await image.hover();
      await expect(page.getByRole("tooltip")).toContainText("image1 · screenshot-1.png");
      await page.mouse.move(0, 0);
      const cardBox = (await card.boundingBox())!;
      expect(cardBox.width).toBeGreaterThanOrEqual(108);
      expect(cardBox.width / cardBox.height).toBeCloseTo(16 / 10, 1);
      // clientHeight is integer-rounded while responsive grid tile heights can be fractional.
      expect((await image.boundingBox())!.height).toBeCloseTo(
        await card.evaluate((node) => node.clientHeight),
        0,
      );
      const railContent = await rail.evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          height:
            node.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
          tallestCard: Math.max(
            ...Array.from(node.querySelectorAll('[data-attachment-chip="image"]')).map(
              (card) => card.getBoundingClientRect().height,
            ),
          ),
        };
      });
      // clientHeight is integer-rounded while card rectangles can be fractional.
      // Wrapped rows grow the rail; no card is ever clipped by it.
      expect(railContent.height).toBeGreaterThanOrEqual(railContent.tallestCard - 1);
      const token = bubble.getByRole("button", {
        name: "Open [image1] (screenshot-1.png) full screen",
        exact: true,
      });
      await expect(token.locator('[data-size]:not([data-size="inherit"])')).toHaveAttribute(
        "data-size",
        "42 B",
      );
      // The token sits on the message's own line: at most the body leading plus the inline strut.
      const leading = await token.evaluate((element) =>
        parseFloat(getComputedStyle(element).lineHeight),
      );
      expect((await token.boundingBox())!.height).toBeLessThanOrEqual(leading + 4);
      const track = dock.locator('[data-pacing-track="reserved"]');
      const summary = dock.locator(".activity-dock-summary");
      const trackBox = (await track.boundingBox())!;
      const summaryBox = (await summary.boundingBox())!;
      const clockBox = (await summary.locator(".activity-dock-clock").boundingBox())!;
      // The walker stays inside the summary row, after its readable label and clock.
      expect(trackBox.x).toBeGreaterThanOrEqual(clockBox.x + clockBox.width - 0.5);
      expect(trackBox.x + trackBox.width).toBeLessThanOrEqual(
        summaryBox.x + summaryBox.width + 0.5,
      );
      expect(trackBox.y).toBeGreaterThanOrEqual(summaryBox.y - 0.5);
      expect(trackBox.y + trackBox.height).toBeLessThanOrEqual(
        summaryBox.y + summaryBox.height + 0.5,
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      if (width === 1440) await page.screenshot({ path: info.outputPath(`chat-${theme}.png`) });
    }
  }
  // Running work stays folded behind its header until the reader opens it.
  await expect(group.locator(".zen-phase-live")).toHaveCount(0);
  await group.locator('summary[aria-label^="Show the steps for"]').first().click();
  const preview = group.locator(".zen-phase-live");
  // The live window is one bounded height rule: min(17.5rem, 45vh).
  expect((await preview.boundingBox())!.height).toBeLessThanOrEqual(17.5 * 16);
  await group.getByRole("button", { name: "Show more", exact: true }).click();
  await expect(group.locator(".zen-phase-live")).toHaveCount(0);
  await expect(group.getByText(/very-long-command-path-0/).first()).toBeVisible();
  await page.setViewportSize({ width: 390, height: 900 });
  // Trail rows keep one line height; a long command ends in an ellipsis inside its row
  // while the row's accessible name keeps the full command.
  const row = group.locator(`summary[aria-label$="very-long-command-path-0.tsx"]`).first();
  const command = row.getByText(/very-long-command-path-0\.tsx/).first();
  await expect(command).toContainText("very-long-command-path-0.tsx");
  expect(
    await command.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        inside: box.left >= 0 && box.right <= innerWidth + 1,
        oneLine: box.height <= parseFloat(style.lineHeight) * 1.5,
        ellipsis: style.textOverflow === "ellipsis",
      };
    }),
  ).toEqual({ inside: true, oneLine: true, ellipsis: true });
  const lastImage = turn.getByRole("button", {
    name: "Open screenshot-7.png full screen",
    exact: true,
  });
  await lastImage.focus();
  await expect(lastImage).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(lastImage).toBeFocused();
  await turn
    .getByRole("button", { name: "Open screenshot-1.png full screen", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("clipped transcript commands stay inline on hover", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/chat/transcript.html?chat-layout");
  const group = page.locator(".transcript-activity-group").last();
  await group.locator('summary[aria-label^="Show the steps for"]').first().click();
  await group.getByRole("button", { name: "Show more", exact: true }).click();
  const row = group.locator(`summary[aria-label$="very-long-command-path-0.tsx"]`).first();
  const command = row.getByText(/very-long-command-path-0\.tsx/).first();
  await expect(command).toBeVisible();
  expect(await command.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  await page.clock.install();
  for (const theme of ["dark", "light"]) {
    await page.mouse.move(0, 0);
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await command.hover();
    await page.clock.fastForward(600);
    await expect(
      page.getByRole("tooltip").filter({ hasText: /very-long-command-path-\d+\.tsx/ }),
    ).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`command-hover-${theme}.png`) });
  }
  await command.click();
  await expect(row.locator("..")).toContainText("readable-output-marker");
});

test("chat code and command results remain compact until explicitly opened", async ({
  page,
}, info) => {
  await page.goto("/tests/browser/chat/transcript.html?artifacts", {
    waitUntil: "domcontentloaded",
  });
  await expect(page.locator("[data-tool-inspection]")).toHaveCount(0);
  // Running work stays folded behind its header until the reader opens it.
  await expect(page.locator(".zen-phase-live")).toHaveCount(0);
  await page.locator('summary[aria-label^="Show the steps for"]').first().click();
  await page.locator('summary[aria-label^="Show changes for"]').click();
  const code = page.locator("[data-tool-inspection]").first();
  await expect(code).toContainText("saved-code-marker");
  await expect(code.locator("pre")).toHaveCSS("user-select", "text");
  await page.locator('summary[aria-label^="Show output for"]').click();
  await expect(page.locator("[data-tool-inspection]").last()).toContainText("output-marker");
  await page.setViewportSize({ width: 420, height: 800 });
  await expect(code).toBeVisible();
  let previousGeometry = "";
  let stableSamples = 0;
  await expect
    .poll(async () => {
      const geometry = await code.evaluate((node) => {
        const panel = node.getBoundingClientRect();
        const header = node.querySelector("button")!.getBoundingClientRect();
        return JSON.stringify([
          panel.x,
          panel.y,
          panel.width,
          panel.height,
          header.y,
          header.height,
        ]);
      });
      stableSamples = geometry === previousGeometry ? stableSamples + 1 : 0;
      previousGeometry = geometry;
      return stableSamples;
    })
    .toBeGreaterThanOrEqual(2);
  const copy = code.getByRole("button", { name: "Copy", exact: true });
  // Visibility alone allows a partly clipped button inside the pinned live phase.
  // Both edges must be hit-testable after the responsive layout has settled.
  await expect
    .poll(() =>
      copy.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return [rect.top + 1, rect.bottom - 1].every((y) =>
          node.contains(document.elementFromPoint(rect.left + rect.width / 2, y)),
        );
      }),
    )
    .toBe(true);
  await expect(page.locator('summary[aria-label^="Hide output for"]').first()).toBeInViewport({
    // The summary row carries a 6px hover overhang that the viewport edge may clip by a pixel.
    ratio: 0.95,
  });
  const box = await code.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(420);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: info.outputPath("chat-code-details.png") });
  // Only the changes and the output the reader opened are open; the reader closes both.
  const openOutputs = page.locator('summary[aria-label^="Hide output for"]');
  await expect(openOutputs).toHaveCount(2);
  // Close one at a time and wait for each to settle, so a click never targets a summary that the
  // previous close is still re-rendering.
  for (let left = 2; left > 0; left -= 1) {
    await openOutputs.first().click();
    await expect(openOutputs).toHaveCount(left - 1);
  }
  await expect(page.locator("[data-tool-inspection]")).toHaveCount(0);
  await expect
    .poll(() => page.locator(".zen-phase-live").evaluate((node) => node.clientHeight))
    .toBeLessThanOrEqual(120);
});

test("a chat CSV opens an actual worker-backed table and returns focus after Escape", async ({
  page,
}, info) => {
  await page.goto("/tests/browser/chat/transcript.html?artifacts", {
    waitUntil: "domcontentloaded",
  });
  const trigger = page.getByRole("button", { name: "Open results.csv full screen", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("passed", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Build", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("chat-csv-preview.png") });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("a message being sent is a normal bubble without draft controls", async ({ page }, info) => {
  await page.goto("/tests/browser/chat/transcript.html?message-bubbles");
  const sending = page.locator('[data-prompt-anchor="sending-user"]');
  // The message text carries its own empty copy announcement; this is the delivery status.
  await expect(sending.getByRole("status").filter({ hasText: "Sending…" })).toBeVisible();
  await expect(sending.locator('[data-draft="true"]')).toHaveCount(0);
  await expect(sending.getByRole("button", { name: /draft/i })).toHaveCount(0);
  for (const width of [800, 1280])
    for (const theme of ["dark", "light"]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await sending.screenshot({ path: info.outputPath(`sending-${width}-${theme}.png`) });
    }
});
