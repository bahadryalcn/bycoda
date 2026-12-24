import { expect, test, type Locator } from "@playwright/test";

async function compactAccentCounter(counter: Locator) {
  await expect(counter).toBeVisible();
  const presentation = await counter.evaluate((element) => {
    const style = getComputedStyle(element);
    const probe = document.createElement("span");
    probe.style.color = "var(--ui-tone-accent-fg)";
    probe.style.lineHeight = "var(--ui-leading-caption)";
    element.append(probe);
    const accent = getComputedStyle(probe).color;
    const captionLeading = parseFloat(getComputedStyle(probe).lineHeight);
    probe.remove();
    return {
      captionLeading,
      height: element.getBoundingClientRect().height,
      color: style.color,
      accent,
      lineHeight: style.lineHeight,
      fontSize: style.fontSize,
      border: style.borderTopWidth,
      background: style.backgroundColor,
      overflow: element.scrollWidth > element.clientWidth,
    };
  });
  // Counters carry no minimum box of their own: they take the surrounding text's line
  // (DESIGN.md "Badges and status tones"), so they never exceed the caption leading
  // and never shrink below their own glyphs.
  expect(presentation.height).toBeGreaterThanOrEqual(parseFloat(presentation.fontSize));
  expect(presentation.height).toBeLessThanOrEqual(presentation.captionLeading);
  expect(presentation.color).toBe(presentation.accent);
  expect(parseFloat(presentation.lineHeight)).toBeLessThanOrEqual(18);
  expect(presentation.border).toBe("0px");
  expect(presentation.background).toBe("rgba(0, 0, 0, 0)");
  expect(presentation.overflow).toBe(false);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("bycoda.language", "en");
    Object.assign(window, {
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWebview: { label: "fixture" }, currentWindow: { label: "fixture" } },
        transformCallback: () => 1,
        unregisterCallback: () => {},
        invoke: async (command: string, args?: { method?: string }) => {
          if (command === "git_diff_index")
            return { repository: true, branch: "main", files: [], additions: 0, deletions: 0 };
          if (command === "git_branches") return { current: "main", detached: false, branches: [] };
          if (command === "git_worktrees") return { defaultRoot: "/fixture", worktrees: [] };
          if (command === "git_status") return { files: [], branch: "main" };
          if (command === "remote_machines") return [];
          if (command === "remote_request" && args?.method === "models.list")
            return { models: {}, errors: {} };
          if (command === "plugin:event|listen") return 1;
          if (command === "plugin:window|is_visible" || command === "plugin:window|is_focused")
            return true;
          return [];
        },
      },
    });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("shell counts stay compact and follow custom accents in both rail presentations", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  // WebKit reports a layout that settles over two frames as a page error; the app ignores it too.
  page.on("pageerror", (error) => {
    if (!error.message.startsWith("ResizeObserver loop")) errors.push(error.message);
  });
  for (const expanded of [false, true]) {
    for (const count of [1, 38, 120]) {
      await page.goto(
        `/tests/browser/app-shell/compact-navigation.html?badgeCount=${count}${expanded ? "&expandedRail" : ""}`,
      );
      // The Sessions tab shows the compact accent count in both presentations; the compact
      // rail's always-present Workspace action adds a CountBadge (the expanded sidebar
      // has no such action), so each count is checked against its own owner.
      const sessionsTab = page.getByRole("tab", { name: /^Sessions, \d+ working sessions?$/ });
      const working = sessionsTab.locator("[data-workspace-working-count]");
      const workingCount = Math.min(count, 9);
      const workingLabel = `${workingCount} working ${workingCount === 1 ? "session" : "sessions"}`;
      await expect(working).toHaveText(String(workingCount));
      // The badge is decorative; a screen-reader-only live region carries the meaning.
      await expect(working).toHaveAttribute("aria-hidden", "true");
      await expect(sessionsTab.getByText(/^\d+ working sessions?$/)).toHaveText(workingLabel);
      const railAction = page.getByRole("button", { name: "Workspace", exact: true });
      if (expanded) {
        await expect(railAction).toHaveCount(0);
      } else {
        const railWorking = railAction.locator("[data-workspace-working-count]");
        await expect(railWorking).toHaveText(String(workingCount));
        await expect(railWorking).toHaveAttribute("aria-hidden", "true");
        await expect(railWorking).toHaveAttribute("data-count-badge", "");
        await expect(railAction).toHaveAccessibleDescription(workingLabel);
        await expect(railAction.getByText(/^\d+ working sessions?$/)).toHaveText(workingLabel);
      }
      for (const light of [false, true]) {
        await page.evaluate((light) => {
          document.documentElement.classList.toggle("theme-light", light);
          document.documentElement.style.setProperty(
            "--user-accent-color",
            light ? "#8a268e" : "#e6a43c",
          );
        }, light);
        for (const width of [1280, 800]) {
          await page.setViewportSize({ width, height: 900 });
          const pane = page.locator('aside[data-side-pane="workspace"]');
          await pane.evaluate((el) => el.style.setProperty("inline-size", "245px", "important"));
          await expect(sessionsTab.locator(".workspace-tab-dot")).toBeVisible();
          await expect(working).toBeHidden();
          await pane.evaluate((el) => el.style.setProperty("inline-size", "420px", "important"));
          await compactAccentCounter(working);
          await expect(sessionsTab.locator(".workspace-tab-dot")).toBeHidden();
          const owner = page.getByRole("button", {
            name: `Recovered sessions (${count})`,
            exact: true,
          });
          await expect(owner).toBeVisible();
          const recoveryCount = owner.locator("[data-count-badge]");
          await expect(recoveryCount).toHaveText(count > 99 ? "99+" : String(count));
          await expect(recoveryCount).toHaveCSS("height", "13px");
          await expect(recoveryCount).toHaveCSS("font-size", "10px");
          await expect(recoveryCount).toHaveAttribute("data-count-badge-tone", "accent");
          const accent = await recoveryCount.evaluate((element) => {
            const probe = document.createElement("span");
            probe.style.backgroundColor = "var(--ui-tone-accent-solid)";
            probe.style.color = "var(--ui-tone-accent-on-solid)";
            element.append(probe);
            const style = getComputedStyle(probe);
            const colors = { background: style.backgroundColor, ink: style.color };
            probe.remove();
            return colors;
          });
          await expect(recoveryCount).toHaveCSS("background-color", accent.background);
          await expect(recoveryCount).toHaveCSS("color", accent.ink);
          await owner.focus();
          await page.keyboard.press("Enter");
          await expect(page.getByLabel("Selected action", { exact: true })).toHaveText(
            "Recovered sessions",
          );
          const settings = page.getByRole("button", { name: "Settings", exact: true });
          const icon = (await owner.boundingBox())!;
          const badge = (await recoveryCount.boundingBox())!;
          const glyph = (await owner.locator("svg").boundingBox())!;
          expect(badge.y).toBeGreaterThanOrEqual(icon.y);
          expect(badge.y + badge.height / 2).toBeLessThan(glyph.y + glyph.height / 2);
          expect(badge.x + badge.width).toBeLessThanOrEqual(icon.x + icon.width + 0.5);
          expect(badge.x + badge.width).toBeLessThanOrEqual(width);
          const settingsBox = (await settings.boundingBox())!;
          if (expanded) {
            expect(icon.x + icon.width).toBeLessThanOrEqual(settingsBox.x);
            expect(icon.y).toBe(settingsBox.y);
          } else {
            expect(icon.y + icon.height).toBeLessThanOrEqual(settingsBox.y);
          }
          const neutral = page.getByTestId("neutral-count");
          expect((await neutral.boundingBox())!.height).toBeLessThanOrEqual(18);
          const neutralInk = await neutral.evaluate((element) => {
            const probe = document.createElement("span");
            probe.style.color = "var(--ui-tone-neutral-fg)";
            element.append(probe);
            const color = getComputedStyle(probe).color;
            probe.remove();
            return color;
          });
          await expect(neutral).toHaveCSS("color", neutralInk);
          await expect(working).not.toHaveCSS("color", neutralInk);
          expect(
            await page
              .getByTestId("info-label")
              .evaluate((element) => getComputedStyle(element).color),
          ).not.toBe(await working.evaluate((element) => getComputedStyle(element).color));
          if (count === 38) {
            await page.screenshot({
              path: `temp/verification/recovery-footer-icon/${testInfo.project.name}/${expanded ? "expanded" : "compact"}-${light ? "light" : "dark"}-${width}.png`,
            });
          }
        }
      }
    }
  }
  expect(errors).toEqual([]);
});

test("notification count stays inside the footer at each density and text scale", async ({
  page,
}) => {
  for (const expanded of [false, true]) {
    await page.goto(
      `/tests/browser/app-shell/compact-navigation.html?notificationBell&notificationCount=19${expanded ? "&expandedRail" : ""}`,
    );
    const bell = page.getByRole("button", { name: "Notifications", exact: true });
    const badge = bell.locator("[data-notification-badge]");
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText("");
    await expect(bell).toHaveAccessibleDescription("19");
    for (const density of ["compact", "comfortable", "touch"]) {
      for (const textSize of [14, 16, 18]) {
        await page.evaluate(
          ({ density, textSize }) => {
            document.documentElement.dataset.controlDensity = density;
            document.documentElement.style.setProperty("--ui-type-scale", String(textSize / 14));
          },
          { density, textSize },
        );
        if (density === "compact" && textSize === 14) {
          for (const theme of ["light", "dark"]) {
            await page.evaluate((theme) => {
              document.documentElement.classList.toggle("theme-light", theme === "light");
            }, theme);
            for (const width of [800, 1280]) {
              await page.setViewportSize({ width, height: 900 });
              await page.screenshot({
                path: `temp/verification/footer-badge-polish/${process.env.FOOTER_CAPTURE ?? "after"}-${expanded ? "expanded" : "compact"}-${theme}-${width}.png`,
              });
            }
          }
        }
        const bounds = (await badge.boundingBox())!;
        const titlebar = (await bell
          .locator("xpath=ancestor::header[contains(@class,'bycoda-titlebar')]")
          .boundingBox())!;
        expect
          .soft(bounds.y, `${density}, ${textSize}px, expanded=${expanded}`)
          .toBeGreaterThanOrEqual(titlebar.y);
        const visible = await badge.evaluate(
          (element) =>
            new Promise<number>((resolve) => {
              const observer = new IntersectionObserver(([entry]) => {
                observer.disconnect();
                resolve(entry.intersectionRatio);
              });
              observer.observe(element);
            }),
        );
        expect.soft(visible).toBe(1);
      }
    }
  }
});
