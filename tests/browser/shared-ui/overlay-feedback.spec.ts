import { expect, test, type Page } from "@playwright/test";
import {
  PANE_MATRIX,
  countVisibleMessages,
  expectAnnouncedOnce,
  expectFailureShownOnce,
  expectLayoutContracts,
  openPane,
  watchAnnouncements,
} from "../support/uiLayoutAssertions";

declare global {
  interface Window {
    __counters: Record<string, number>;
    __clipboard: { writes: string[]; mode: "ok" | "fail" };
  }
}

const URL = "/tests/browser/shared-ui/overlay-feedback.html";
// FEEDBACK_CAPTURE="baseline-" (or "" for the final set) writes the evidence PNGs.
const prefix = process.env.FEEDBACK_CAPTURE;
const outDir = "temp/verification/2026-10-28-session5-overlays/feedback";

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    test(`dismiss stays beside wrapped copy ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await open(page, `?view=dismiss-layout&theme=${theme}`);
      const rows = page
        .getByTestId("dismiss-layout")
        .getByRole("status")
        .or(page.getByTestId("dismiss-layout").getByRole("alert"));
      await page.screenshot({
        path: `temp/verification/remote-alert-layout/${process.env.ALERT_LAYOUT_CAPTURE ?? "after"}-${theme}-${width}.png`,
      });
      for (const row of await rows.all()) {
        const dismiss = row.getByRole("button", { name: "Dismiss", exact: true });
        const geometry = await dismiss.evaluate((button) => {
          const bounds = button.getBoundingClientRect();
          const region = button.closest('[role="status"], [role="alert"]')!;
          const glyph = region.querySelector("svg")!.getBoundingClientRect();
          const box = region.getBoundingClientRect();
          return {
            top: bounds.top,
            right: bounds.right,
            glyphTop: glyph.top,
            rowRight: box.right,
            overflow: region.scrollWidth > region.clientWidth,
          };
        });
        expect(Math.abs(geometry.top - geometry.glyphTop)).toBeLessThan(16);
        expect(geometry.right).toBeLessThanOrEqual(geometry.rowRight + 1);
        expect(geometry.overflow).toBe(false);
      }
      await rows
        .filter({ hasText: "Retry" })
        .getByRole("button", { name: "Retry", exact: true })
        .click();
      expect(await counter(page, "retry-layout")).toBe(1);
      await rows.first().getByRole("button", { name: "Dismiss", exact: true }).click();
      await expect.poll(() => counter(page, "dismiss-info")).toBe(1);
    });

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    test(`visual family matrix ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const folder = "temp/verification/shared-family-matrix";
      await open(page, `?theme=${theme}`);
      for (const state of ["loading", "empty", "failure", "progress"]) {
        const section = page.locator(`[data-section="${state}"]`);
        await expect(section).toBeVisible();
        await section.screenshot({ path: `${folder}/${state}-${theme}-${width}.png` });
      }
      const records = page.getByTestId("skeleton-content");
      await expect(records).not.toBeVisible();
      await page.getByRole("button", { name: "Toggle loading", exact: true }).click();
      await expect(records).toBeVisible();
      await page.goto(`/tests/browser/shared-ui/overlay-popups.html?theme=${theme}`);
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      for (const state of ["modal-md", "sheet"]) {
        await page.getByTestId(`open-${state}`).click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await page.screenshot({ path: `${folder}/${state}-${theme}-${width}.png` });
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
      }
      await page.goto(`/tests/browser/shared-ui/overlay-menus.html?theme=${theme}`);
      await page.locator('[data-trigger="dropdown"]').click();
      await expect(page.getByRole("menu", { name: "Item actions" })).toBeVisible();
      await page.getByRole("menuitem", { name: "Copy path", exact: true }).hover();
      await page.screenshot({ path: `${folder}/menu-dropdown-${theme}-${width}.png` });
      await page.keyboard.press("Escape");
      await page.locator('[data-trigger="ctx-center"]').click();
      const menu = page.getByRole("menu", { name: "Point actions" });
      await expect(menu).toBeVisible();
      await menu.getByRole("menuitem", { name: "Open with", exact: true }).hover();
      await expect(page.getByRole("menu", { name: "Open with", exact: true })).toBeVisible();
      await page.screenshot({ path: `${folder}/menu-context-${theme}-${width}.png` });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    });

async function open(page: Page, query = "") {
  await page.goto(`${URL}${query}`);
  await page.waitForSelector("[data-section], main, section");
  await page.waitForTimeout(700);
}
const counter = (page: Page, name: string) =>
  page.evaluate((key) => window.__counters[key] ?? 0, name);

for (const theme of ["light", "dark"]) {
  for (const width of [1280, 800, 320]) {
    test(`consent toast footer ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await open(page, `?theme=${theme}`);
      await page.getByRole("button", { name: "Show consent toast", exact: true }).click();
      const card = page.locator("[data-toast-stack] [data-toast-tone]");
      await expect(card).toBeVisible();
      await page.waitForTimeout(500);
      if (process.env.TOAST_CAPTURE) {
        await card.screenshot({
          path: `temp/verification/2026-11-12-toast-footer/${process.env.TOAST_CAPTURE}-${theme}-${width}.png`,
        });
      }
      const buttons = card.getByRole("button").filter({ hasNot: page.locator("svg") });
      const boxes = await buttons.evaluateAll((nodes) =>
        nodes.map((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x, y, width, height };
        }),
      );
      expect(boxes).toHaveLength(3);
      if (width >= 800) expect(new Set(boxes.map((box) => box.y)).size).toBe(1);
      const bounds = (await card.boundingBox())!;
      for (const box of boxes) {
        expect(box.x).toBeGreaterThanOrEqual(bounds.x);
        expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
        expect(box.y + box.height).toBeLessThanOrEqual(bounds.y + bounds.height);
      }
      await card.getByRole("button", { name: "Gönderme", exact: true }).click();
      expect(await counter(page, "Gönderme")).toBe(1);
      await card.getByRole("button", { name: "Dismiss notice" }).click();
      await expect(card).toHaveCount(0);
    });
  }
}

test.describe("evidence captures", () => {
  test.skip(prefix === undefined, "set FEEDBACK_CAPTURE to write screenshots");
  const sections = ["status", "notices", "empty", "failure", "progress"];
  for (const theme of ["light", "dark"] as const) {
    for (const [width, height] of [
      [1280, 800],
      [800, 800],
      [390, 800],
    ] as const) {
      test(`sections ${theme} ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await open(page, `?theme=${theme}`);
        for (const name of sections) {
          const section = page.locator(`[data-section="${name}"]`);
          // Fit the viewport to the section so one capture shows it whole.
          const box = (await section.boundingBox())!;
          await page.setViewportSize({ width, height: Math.ceil(box.height) + 40 });
          await page.waitForTimeout(250);
          await section.screenshot({ path: `${outDir}/${prefix}${name}-${theme}-${width}.png` });
          await page.setViewportSize({ width, height });
        }
      });
    }
    test(`toast stack ${theme}`, async ({ page }) => {
      for (const width of [1280, 800]) {
        await page.setViewportSize({ width, height: 800 });
        await open(page, `?theme=${theme}`);
        const add = page.getByRole("button", { name: "Add toast" });
        for (let i = 0; i < 4; i++) await add.click();
        await page.mouse.move(10, 10);
        await page.waitForTimeout(500);
        const clip = { x: width - 420, y: 380, width: 420, height: 420 };
        await page.screenshot({
          path: `${outDir}/${prefix}stack-closed-${theme}-${width}.png`,
          clip,
        });
        await page.locator("[data-toast-stack]").hover();
        await page.waitForTimeout(500);
        await page.screenshot({
          path: `${outDir}/${prefix}stack-open-${theme}-${width}.png`,
          clip,
        });
      }
    });
    test(`boot ${theme}`, async ({ page }) => {
      for (const [width, height, tag] of [
        [1280, 800, "1280"],
        [390, 700, "390"],
        [800, 360, "800-short"],
      ] as const) {
        await page.setViewportSize({ width, height });
        await open(page, `?view=boot&theme=${theme}`);
        await page.screenshot({ path: `${outDir}/${prefix}boot-${theme}-${tag}.png` });
        await page.getByRole("button", { name: "Show details" }).click();
        await page.waitForTimeout(150);
        await page.screenshot({ path: `${outDir}/${prefix}boot-details-${theme}-${tag}.png` });
      }
    });
    test(`reduced motion ${theme}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 1280, height: 800 });
      await open(page, `?theme=${theme}`);
      await page
        .locator('[data-section="progress"]')
        .screenshot({ path: `${outDir}/${prefix}progress-reduced-${theme}-1280.png` });
    });
  }
});

test.describe("feedback behavior", () => {
  test("status roles: danger asserts, others are polite, decorative indicator is hidden", async ({
    page,
  }) => {
    await open(page);
    const alerts = page.getByTestId("alerts");
    // The danger alert and the inline danger row assert; the other tones stay polite.
    await expect(alerts.getByRole("alert")).toHaveCount(2);
    await expect(alerts.getByRole("alert").first()).toContainText("Could not reach the host");
    await expect(alerts.getByRole("status").filter({ hasText: "Indexing started" })).toHaveCount(1);
    await expect(alerts.getByRole("status")).not.toHaveCount(0);
    const announced = page.getByTestId("working-announced");
    await expect(announced).toHaveAttribute("role", "status");
    await expect(announced.locator('[aria-hidden="true"]').first()).toBeAttached();
    const decorative = page.getByTestId("working-decorative");
    await expect(decorative.locator('[aria-hidden="true"]').first()).toBeAttached();
    await page.getByRole("button", { name: "Announce failure" }).click();
    await expect(page.getByTestId("live-result")).toHaveAttribute("role", "alert");
    await page.getByRole("button", { name: "Announce success" }).click();
    await expect(page.getByTestId("live-result")).toHaveAttribute("role", "status");
    // Distinct glyphs: info and warning no longer share one icon.
    const glyph = (name: string) =>
      alerts.getByText(name).locator("xpath=ancestor::*[@role][1]").locator("svg").first();
    expect(await glyph("Indexing started").innerHTML()).not.toEqual(
      await glyph("Provider needs attention").innerHTML(),
    );
    // The action slot is reachable.
    await alerts.getByRole("button", { name: "Retry" }).click();
    expect(await counter(page, "alert-retry")).toBe(1);
  });

  test("badge grammar: counts are tabular, capped counts keep their number, dots are named", async ({
    page,
  }) => {
    await open(page);
    await expect(page.getByLabel("128", { exact: true })).toContainText("9+");
    const numeric = await page
      .locator('[data-section="status"]')
      .getByText("12", { exact: true })
      .first()
      .evaluate((node) => {
        const badge = node.closest("span[class*='count']") as HTMLElement;
        return getComputedStyle(badge).fontVariantNumeric;
      });
    expect(numeric).toContain("tabular-nums");
    await expect(page.getByRole("img", { name: "Offline" })).toBeVisible();
  });

  test("FailureState previews a bounded diagnostic and copies the complete text", async ({
    page,
  }) => {
    await open(page);
    const frame = page.locator('[data-frame="failure-long"]');
    await frame.getByRole("button", { name: "Show details" }).click();
    const pre = frame.getByLabel("Error details");
    const shown = (await pre.textContent()) ?? "";
    expect(shown.length).toBe(8000);
    expect(shown).toContain("HEAD-MARKER");
    expect(shown).not.toContain("TAIL-MARKER");
    await expect(frame.locator("[data-preview-note]")).toContainText("Showing the first 8,000 of");
    await frame.getByRole("button", { name: "Copy details" }).click();
    await expect(frame.getByRole("button", { name: "Copied" })).toBeVisible();
    const write = await page.evaluate(() => window.__clipboard.writes[0]);
    expect(write.startsWith("Could not load the workspace\n\nHEAD-MARKER")).toBe(true);
    expect(write.endsWith("TAIL-MARKER")).toBe(true);
    expect(write.length).toBeGreaterThan(17000);
    await expect(frame.locator("[data-preview-note]")).toBeVisible();
  });

  test("copy failure announces, shows and selects the complete text for manual copy", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => (window.__clipboard.mode = "fail"));
    const frame = page.locator('[data-frame="failure-long"]');
    await frame.getByRole("button", { name: "Show details" }).click();
    await frame.getByRole("button", { name: "Copy details" }).click();
    await expect(frame.getByRole("status")).toContainText("Could not copy");
    const pre = frame.getByLabel("Error details");
    await expect(pre).toContainText("TAIL-MARKER");
    await expect(frame.locator("[data-preview-note]")).toHaveCount(0);
    await expect(pre).toBeFocused();
    const selected = await page.evaluate(() => getSelection()?.toString() ?? "");
    expect(selected).toContain("HEAD-MARKER");
    expect(selected).toContain("TAIL-MARKER");
    // Retry works afterwards without losing the details.
    await page.evaluate(() => (window.__clipboard.mode = "ok"));
    await frame.getByRole("button", { name: "Copy details" }).click();
    await expect(frame.getByRole("button", { name: "Copied" })).toBeVisible();
  });

  test("retry stays with the caller and a pending retry blocks a duplicate", async ({ page }) => {
    await open(page);
    const frame = page.locator('[data-frame="failure-pending"]');
    const retry = frame.getByRole("button", { name: "Reconnect" });
    await expect(retry).toBeVisible();
    await retry.dblclick();
    await expect(retry).toHaveAttribute("aria-busy", "true");
    await retry.click({ force: true });
    expect(await counter(page, "failure-retry-pending")).toBe(1);
    await expect(retry).not.toHaveAttribute("aria-busy", "true", { timeout: 4000 });
    await retry.click();
    expect(await counter(page, "failure-retry-pending")).toBe(2);
    await page
      .locator('[data-frame="failure-short"]')
      .getByRole("button", { name: "Try again" })
      .click();
    expect(await counter(page, "failure-retry-short")).toBe(1);
  });

  test("RecoveryBoundary shows a labelled failure, retries and resets on a key change", async ({
    page,
  }) => {
    await open(page);
    const frame = page.locator('[data-frame="boundary"]');
    await page.getByRole("button", { name: "Break the view" }).click();
    await expect(frame.getByRole("alert")).toContainText("This view could not be displayed");
    await expect(frame.getByRole("button", { name: "Try again" })).toBeVisible();
    await frame.getByRole("button", { name: "Back to workspace" }).click();
    expect(await counter(page, "boundary-back")).toBe(1);
    // Retrying a view that still throws stays failed instead of looping.
    await frame.getByRole("button", { name: "Try again" }).click();
    await expect(frame.getByRole("alert")).toBeVisible();
    await page.getByRole("button", { name: "Change reset key" }).click();
    await expect(page.getByTestId("boundary-ok")).toBeVisible();
  });

  test("progress exposes determinate, zero, full and unknown values without fake completion", async ({
    page,
  }) => {
    await open(page);
    const bar = (name: string) =>
      page.getByTestId("progress-list").getByRole("progressbar", { name });
    const unknown = bar("Unknown duration");
    await expect(unknown).not.toHaveAttribute("aria-valuenow", /.*/);
    await expect(unknown).toHaveAttribute("aria-busy", "true");
    await expect(bar("Not started")).toHaveAttribute("aria-valuenow", "0");
    await expect(bar("Not started")).toHaveAttribute("aria-valuetext", "0%");
    await expect(bar("Almost there")).toHaveAttribute("aria-valuetext", "99%");
    await expect(bar("Almost there").locator("svg")).toHaveCount(0);
    await expect(bar("Finished")).toHaveAttribute("aria-valuenow", "100");
    await expect(bar("Finished").locator("svg")).toHaveCount(1);
    await expect(page.getByRole("meter", { name: "Quota remaining" })).toHaveAttribute(
      "aria-valuetext",
      "18% remaining",
    );
  });

  test("skeleton and unknown progress stop moving for reduced motion and decorative off", async ({
    page,
  }) => {
    const animationNames = () =>
      page.evaluate(() => {
        const name = (selector: string) =>
          getComputedStyle(document.querySelector(selector)!).animationName;
        return {
          line: name('[data-testid="skeleton-list"] [class*="_line_"]'),
          unknown: name('[data-testid="progress-list"] [class*="unknown"]'),
        };
      });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await open(page);
    const moving = await animationNames();
    expect(moving.line).not.toBe("none");
    expect(moving.unknown).not.toBe("none");
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await animationNames()).toEqual({ line: "none", unknown: "none" });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await open(page, "?motion=off");
    expect(await animationNames()).toEqual({ line: "none", unknown: "none" });
    // The placeholder is a labelled busy status, then real content replaces it.
    const skeleton = page.getByRole("status", { name: "Loading records" });
    await expect(skeleton).toHaveAttribute("aria-busy", "true");
    await page.getByRole("button", { name: "Toggle loading" }).click();
    await expect(page.getByTestId("skeleton-content")).toBeVisible();
    await expect(skeleton).toHaveCount(0);
  });

  test("ordinary danger notices expire after ten focused seconds", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
    await open(page, "?notice");
    await expect(page.locator("[data-toast-stack]").getByRole("alert")).toContainText(
      "The release feed returned 503",
    );
    await page.clock.fastForward(9_999);
    expect(await counter(page, "dismiss-danger")).toBe(0);
    await page.clock.fastForward(1);
    expect(await counter(page, "dismiss-danger")).toBe(1);
  });

  test("explicitly persistent danger notices announce assertively and keep a pending retry single", async ({
    page,
  }) => {
    await page.clock.install();
    await open(page, "?persistent-notice");
    const notice = page.locator("[data-toast-stack]").getByRole("alert");
    await expect(notice).toContainText("The release feed returned 503");
    await page.clock.fastForward(120_000);
    expect(await counter(page, "dismiss-danger")).toBe(0);
    await expect(notice).toBeVisible();
    const retry = notice.getByRole("button", { name: "Retry" });
    await retry.click();
    await expect(retry).toHaveAttribute("aria-busy", "true");
    await retry.click({ force: true });
    expect(await counter(page, "notice-retry")).toBe(1);
    await page.clock.fastForward(1000);
    await expect(retry).not.toHaveAttribute("aria-busy", "true");
    // Both controls center on the title and message as a single block.
    const [title, message, action, dismiss] = await Promise.all([
      notice.getByText("Update failed").boundingBox(),
      notice.getByText("The release feed returned 503").boundingBox(),
      retry.boundingBox(),
      notice.getByRole("button", { name: "Dismiss notice" }).boundingBox(),
    ]);
    expect(title!.y).toBeLessThan(message!.y);
    expect(action!.x).toBeGreaterThanOrEqual(message!.x + message!.width);
    const copyCenter = (title!.y + message!.y + message!.height) / 2;
    for (const control of [action!, dismiss!]) {
      expect(Math.abs(control.y + control.height / 2 - copyCenter)).toBeLessThanOrEqual(1);
    }
    await page.getByRole("button", { name: "Show file action error" }).click();
    const fileError = page
      .getByRole("alert")
      .filter({ hasText: "Couldn’t open the file in its default app" });
    await page.clock.fastForward(60_000);
    await expect(fileError).toBeVisible();
    // A reason that fits shows in the card itself, with no Details link.
    await expect(fileError).toContainText("Could not rename the file.");
    await expect(fileError.getByRole("button", { name: /^Details/ })).toHaveCount(0);
  });

  test("a long toast detail sits behind Details at the card's bottom end", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Show long detail toast" }).click();
    const card = page.getByRole("alert").filter({ hasText: "The server action failed." });
    await expect(card).not.toContainText("spawn pnpm ENOENT");
    const details = card.getByRole("button", { name: /^Details/ });
    const [box, trigger, retry, title] = await Promise.all([
      card.boundingBox(),
      details.boundingBox(),
      card.getByRole("button", { name: "Retry" }).boundingBox(),
      card.getByText("The server action failed.").boundingBox(),
    ]);
    // Bottom row, below the title, ending at the card's inline end with the action last.
    expect(trigger!.y).toBeGreaterThan(title!.y + title!.height - 1);
    expect(trigger!.x + trigger!.width).toBeLessThanOrEqual(retry!.x);
    expect(box!.x + box!.width - (retry!.x + retry!.width)).toBeLessThanOrEqual(16);
    await details.click();
    const panel = page.getByRole("dialog", { name: /^Details/ });
    await expect(panel).toContainText("spawn pnpm ENOENT");
    // The panel lines up with the trigger's end instead of spilling past the card's start.
    const opened = (await panel.boundingBox())!;
    expect(Math.abs(opened.x + opened.width - (trigger!.x + trigger!.width))).toBeLessThanOrEqual(
      2,
    );
  });

  test("toasts stack newest in front and fan out on hover", async ({ page }) => {
    await open(page);
    const add = page.getByRole("button", { name: "Add toast" });
    for (let i = 0; i < 4; i++) await add.click();
    const stack = page.locator("[data-toast-stack]");
    const items = stack.locator("[data-toast-item]:not([data-toast-leaving])");
    const front = stack.locator('[data-toast-item][data-front="true"]:not([data-toast-leaving])');
    await expect(items).toHaveCount(4);
    await expect(front).toContainText("Update failed");
    // Three show at once; the oldest waits behind them, out of reach.
    await expect(stack.locator("[data-toast-item][inert]")).toHaveCount(1);
    await page.waitForTimeout(400);
    const closed = (await stack.boundingBox())!.height;
    const frontHeight = (await front.boundingBox())!.height;
    expect(closed).toBeCloseTo(frontHeight + 28, 0);
    await stack.hover();
    await expect(stack.locator('[data-toast-item][data-expanded="true"]')).toHaveCount(4);
    await expect.poll(async () => (await stack.boundingBox())!.height).toBeGreaterThan(closed + 60);
    // A dismissed toast leaves a fading picture of itself, which then goes too.
    await page.evaluate(() => {
      new MutationObserver((records) => {
        for (const record of records)
          for (const node of record.addedNodes)
            if (node instanceof HTMLElement && node.hasAttribute("data-toast-leaving"))
              window.__counters["stack-copies"] = (window.__counters["stack-copies"] ?? 0) + 1;
      }).observe(document.querySelector("[data-toast-stack]")!, { childList: true });
    });
    await front.getByRole("button", { name: "Dismiss notice" }).click();
    await expect(items).toHaveCount(3);
    await expect.poll(() => counter(page, "stack-copies")).toBe(1);
    await expect(stack.locator("[data-toast-leaving]")).toHaveCount(0);
    expect(await counter(page, "stack-dismiss")).toBe(1);
    await expect(front).toContainText("Sync is slow");
    // The toast that waited behind returns once there is room.
    await expect(stack.locator("[data-toast-item][inert]")).toHaveCount(0);
    // The region leaves the page with its last toast, once that toast has faded.
    for (let left = 3; left > 0; left--)
      await front.getByRole("button", { name: "Dismiss notice" }).click();
    await expect(page.locator("[data-toast-region]")).toHaveCount(0);
    expect(await counter(page, "stack-copies")).toBe(4);
  });

  test("empty states keep one adapter and change only density by context", async ({ page }) => {
    await open(page);
    const pad = (name: string) =>
      page
        .locator(`[data-frame="${name}"] [data-context]`)
        .first()
        .evaluate((node) => parseFloat(getComputedStyle(node).paddingTop));
    const [pagePad, panelPad, listPad] = await Promise.all([
      pad("empty-page"),
      pad("empty-panel"),
      pad("empty-list"),
    ]);
    expect(panelPad).toBeLessThan(pagePad);
    expect(listPad).toBeLessThan(panelPad);
    await expect(page.locator('[data-frame="empty-panel-long"] section')).toHaveAttribute(
      "aria-label",
      "Unavailable",
    );
    await expect(
      page
        .locator('[data-frame="empty-page"]')
        .getByRole("button", { name: "Open folder", exact: true }),
    ).toBeVisible();
    // A caller with no context keeps the page presentation; the document viewers sit in a panel.
    await expect(page.locator('[data-frame="empty-page"] [data-context]')).toHaveAttribute(
      "data-context",
      "page",
    );
    await expect(
      page.locator('[data-frame="empty-consumer-document"] [data-context]'),
    ).toHaveAttribute("data-context", "panel");
  });

  test("boot failure keeps the label and retry reachable by keyboard at narrow and short sizes", async ({
    page,
  }) => {
    for (const [width, height] of [
      [390, 700],
      [800, 360],
    ] as const) {
      await page.setViewportSize({ width, height });
      await open(page, "?view=boot");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      const title = page.getByRole("heading", { level: 1 });
      const retry = page.getByRole("button", { name: "Reload", exact: true });
      for (const box of [await title.boundingBox(), await retry.boundingBox()]) {
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        expect(box!.y + box!.height).toBeLessThanOrEqual(height);
      }
      await page.keyboard.press("Tab");
      await expect(retry).toBeFocused();
      if (prefix !== undefined)
        await page.screenshot({ path: `${outDir}/${prefix}boot-focus-retry-${width}.png` });
      await page.keyboard.press("Tab");
      const toggle = page.getByRole("button", { name: /(Show|Hide) details/ });
      await expect(toggle).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      // Copy sits in the details header, before the scrollable text.
      await page.keyboard.press("Tab");
      const copy = page.getByRole("button", { name: "Copy details" });
      await expect(copy).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
      expect(await page.evaluate(() => window.__clipboard.writes.length)).toBe(1);
      await page.keyboard.press("Tab");
      await expect(page.getByLabel("Error details")).toBeFocused();
    }
  });
});

// Runtime layout contracts for feedback surfaces inside a real 320 px pane.
for (const { theme, width } of PANE_MATRIX)
  test(`feedback surfaces keep their layout contracts in a 320px pane ${theme} ${width}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${URL}?view=pane&theme=${theme}`);
    await openPane(page, { theme, width, pane: '[data-pane="feedback"]' });
    await expectLayoutContracts(page, {
      surface: "feedback alerts, inline message and empty state (320px pane)",
      root: '[data-pane="feedback"]',
      // The unbroken remote machine name is deliberately longer than the pane: it must wrap or
      // truncate, never push the dismiss control out of the alert.
      allow: {},
    });
  });

for (const { theme, width } of PANE_MATRIX)
  test(`one failed operation shows and announces its message once ${theme} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${URL}?view=operations&theme=${theme}`);
    const message = "Could not save the file.";
    const history = ['[data-testid="history"]'];
    const surface = "failed operation toast";
    await watchAnnouncements(page, message);
    await page.getByRole("button", { name: "Fail operation A", exact: true }).click();
    await expectFailureShownOnce(page, { surface, message, history });
    await expectAnnouncedOnce(page, surface);
    // Retry updates the same operation in place: still one visible message, one more announcement
    // is not allowed to stack a second card.
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect.poll(() => counter(page, "retry-a")).toBe(1);
    await expectFailureShownOnce(page, { surface: `${surface} after retry`, message, history });
    // The stored history line stays silent: it is never counted as a notice.
    expect(await countVisibleMessages(page, { surface, message })).toBe(2);
    // A second, distinct operation with identical copy keeps its own card and its own Retry.
    await page.getByRole("button", { name: "Fail operation B", exact: true }).click();
    await expectFailureShownOnce(page, {
      surface: `${surface} (two operations)`,
      message,
      history,
      expected: 2,
    });
    const retries = page.locator("[data-toast-stack]").getByRole("button", {
      name: "Retry",
      exact: true,
    });
    await expect(retries).toHaveCount(2);
    await retries.last().click();
    await expect.poll(() => counter(page, "retry-b")).toBe(1);
    expect(await counter(page, "retry-a")).toBe(1);
    await expectFailureShownOnce(page, {
      surface: `${surface} (two operations after retry)`,
      message,
      history,
      expected: 2,
    });
  });
