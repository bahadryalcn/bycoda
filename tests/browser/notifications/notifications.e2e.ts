import { test, expect, type Locator } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`batched owner approvals in ${theme} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 560 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/notifications/notifications.html?owner&theme=${theme}`);
    await page.getByRole("button", { name: "Request several approvals" }).click();
    const card = page.locator("[data-chat-column]").first();
    await expect(card.getByText("4 requests need approval")).toBeVisible();
    await card.getByRole("button", { name: "Approve", exact: true }).click();
    await card.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(card.getByText("Command: rm -rf dist")).toBeVisible();
    await page.screenshot({
      path: `temp/verification/owner-approval/batch-chat-${theme}-${width}.png`,
    });
    const composer = page.getByRole("region", { name: "Turn activity" });
    await expect(composer).toBeVisible();
    const bounds = (await card.boundingBox())!;
    expect(bounds.y + bounds.height).toBeLessThanOrEqual((await composer.boundingBox())!.y);
    await card.getByRole("button", { name: "Deny", exact: true }).click();

    await page.getByRole("button", { name: "Open settings" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("4 requests need approval")).toBeVisible();
    await expect(dialog.getByText("Command: git push origin main")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Later", exact: true })).toBeFocused();
    await page.screenshot({
      path: `temp/verification/owner-approval/batch-dialog-${theme}-${width}.png`,
    });

    // Later hides the batch without answering it; the conversation still shows it.
    await dialog.getByRole("button", { name: "Later", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByLabel("Batch result")).toHaveText("Pending");
    await page.getByRole("button", { name: "Open chat" }).click();
    await expect(card.getByText("4 requests need approval")).toBeVisible();
    await page.getByRole("button", { name: "Open settings" }).click();
    await expect(dialog).toHaveCount(0);

    // A new request opens the dialog again; Go goes to the conversation that asked.
    await page.getByRole("button", { name: "Request approval" }).click();
    await expect(dialog.getByText("Needs approval", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
    await page.screenshot({
      path: `temp/verification/owner-approval/single-dialog-${theme}-${width}.png`,
    });
    await dialog.getByRole("button", { name: "Go", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(card.getByText("5 requests need approval")).toBeVisible();
    await card.getByRole("button", { name: "Deny", exact: true }).click();
    await card.getByRole("button", { name: "Deny", exact: true }).click();
    await page.screenshot({
      path: `temp/verification/owner-approval/review-chat-${theme}-${width}.png`,
    });
    await card.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByLabel("Batch result")).toHaveText("AADD");
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`owner approval stays above the composer in ${theme} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 560 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/notifications/notifications.html?owner&theme=${theme}`);
    await page.getByRole("button", { name: "Request approval" }).click();
    const card = page.locator("[data-chat-column]").first();
    const composer = page.getByRole("region", { name: "Turn activity" });
    await expect(composer).toBeVisible();
    await card.getByText("Details", { exact: true }).click();
    const bounds = (await card.boundingBox())!;
    const composerBounds = (await composer.boundingBox())!;
    expect(composerBounds.y + composerBounds.height).toBeLessThanOrEqual(560);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(composerBounds.y);
    await page.screenshot({
      path: `temp/verification/owner-approval/chat-${theme}-${width}.png`,
    });
    const details = card.getByRole("region", { name: "Details", exact: true });
    const end = card.getByText("End of comment", { exact: true });
    await expect(end).not.toBeInViewport();
    await details.focus();
    await page.keyboard.press("End");
    await expect(end).toBeInViewport();
    await card.getByText("Details", { exact: true }).click();
    await expect(end).toBeHidden();

    await page.getByRole("button", { name: "Review", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Approve", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Open settings" }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Later", exact: true })).toBeFocused();
    await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
    // The dialog names the project and conversation that asked.
    await expect(dialog.locator(".notification-request-source")).toContainText(
      "Release checklist review",
    );
    await page.screenshot({
      path: `temp/verification/2026-11-26-owner-request-row/dialog-${theme}-${width}.png`,
    });
    await dialog.getByText("Exact request text", { exact: true }).click();
    await expect(dialog.getByText("Exact request for PFDEV-1123", { exact: false })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Approve", exact: true })).toBeInViewport();
    await dialog.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText("Approved", { exact: true })).toBeVisible();
  });
}

for (const { theme, width } of [
  ...themeByWidth([800, 1280]),
  ...themeByWidth([800, 1280], "dark"),
]) {
  test(`${theme} at ${width}px: Harness update layout and completion`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/notifications/notifications.html?harnessUpdate&theme=${theme}`);
    const notice = page.getByLabel("Harness updates", { exact: true });
    await expect(notice).toBeVisible();
    const idle = (await notice.boundingBox())!;
    await notice.screenshot({
      path: `temp/verification/harness-update-toast/available-${theme}-${width}.png`,
    });
    await notice.getByRole("button", { name: "Update", exact: true }).click();
    await expect(notice.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
    // Starting the update must not wrap the actions or grow the card.
    expect((await notice.boundingBox())!.height).toBeCloseTo(idle.height, 0);
    const version = notice.getByText("0.176.0 → 0.177.0", { exact: true });
    expect(
      await version.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getClientRects().length;
      }),
    ).toBe(1);
    await notice.screenshot({
      path: `temp/verification/harness-update-toast/updating-${theme}-${width}.png`,
    });

    await page.evaluate(() => window.dispatchEvent(new Event("fixture-update-finished")));
    await expect(notice).toHaveCount(0);
    const toasts = page.locator("[data-toast-item]:not([data-toast-leaving]) [data-toast-tone]");
    await expect(toasts).toHaveCount(1);
    await expect(toasts).toHaveAttribute("data-toast-tone", "success");
    await expect(toasts).toContainText("0.177.0");
    await toasts.screenshot({
      path: `temp/verification/harness-update-toast/completed-${theme}-${width}.png`,
    });
  });

  test(`${theme} at ${width}px: several harness updates confirm in their rows`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/notifications/notifications.html?harnessUpdate=several&theme=${theme}`,
    );
    const notice = page.getByLabel("Harness updates", { exact: true });
    await expect(notice).toContainText("2 updates available");
    await notice.screenshot({
      path: `temp/verification/harness-update-toast/several-${theme}-${width}.png`,
    });
    const rows = notice.getByRole("article");
    await rows.first().getByRole("button", { name: "Update", exact: true }).click();
    await page.evaluate(() => window.dispatchEvent(new Event("fixture-update-finished")));
    await expect(notice).toContainText("1 of 2 updated");
    await rows.last().getByRole("button", { name: "Update", exact: true }).click();
    await expect(rows.last().getByRole("progressbar")).toBeVisible();
    const card = (await notice.boundingBox())!;
    const row = (await rows.last().boundingBox())!;
    expect(row.width).toBeGreaterThan(card.width - 4);
    await notice.screenshot({
      path: `temp/verification/harness-update-toast/several-running-${theme}-${width}.png`,
    });
  });
}

for (const { theme, width } of [
  ...themeByWidth([800, 1280]),
  ...themeByWidth([800, 1280], "dark"),
]) {
  test(`${theme} at ${width}px: chat notices keep one close control and aligned rows`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const open = async (kind: string) => {
      await page.goto(
        `/tests/browser/notifications/notifications.html?notice=${kind}&theme=${theme}`,
      );
      const card = page.locator("[data-toast-item] [data-toast-tone]");
      await expect(card).toHaveCount(1);
      expect(await card.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      const box = (await card.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      return card;
    };
    const shot = (kind: string, card: Locator) =>
      card.screenshot({ path: `temp/verification/notice-cleanup/${kind}-${theme}-${width}.png` });
    const dismiss = (card: Locator) =>
      card.getByRole("button", { name: "Dismiss notice", exact: true });

    const linked = await open("linked");
    await expect(dismiss(linked)).toHaveCount(1);
    const rows = linked.locator(".linked-activity-notice button").filter({ hasText: "@maya" });
    await expect(rows).toHaveCount(3);
    const boxes = [];
    for (const row of await rows.all()) {
      boxes.push((await row.boundingBox())!);
      const icon = (await row.locator("svg").boundingBox())!;
      const author = (await row.getByText("@maya").boundingBox())!;
      expect(
        Math.abs(icon.y + icon.height / 2 - (author.y + author.height / 2)),
      ).toBeLessThanOrEqual(1.5);
    }
    const gaps = [1, 2].map((i) => boxes[i]!.y - boxes[i - 1]!.y - boxes[i - 1]!.height);
    expect(gaps[0]).toBeGreaterThanOrEqual(3);
    expect(gaps[1]).toBeCloseTo(gaps[0]!, 0);
    // The two actions sit on the card's content edges, mirrored.
    const card = (await linked.boundingBox())!;
    const first = (await linked.getByRole("button", { name: "Address with agent" }).boundingBox())!;
    const second = (await linked.getByRole("button", { name: "Open PR" }).boundingBox())!;
    expect(first.x - card.x).toBeCloseTo(card.x + card.width - second.x - second.width, 0);
    await shot("linked", linked);

    const waiting = await open("waiting");
    await expect(dismiss(waiting)).toHaveCount(0);
    const text = (await waiting.getByText("Your message is saved.").boundingBox())!;
    const takeBack = (await waiting.getByRole("button", { name: /Take back/ }).boundingBox())!;
    expect(takeBack.x).toBeGreaterThanOrEqual(text.x + text.width - 1);
    expect(takeBack.y).toBeLessThan(text.y + text.height);
    expect(takeBack.y + takeBack.height).toBeGreaterThan(text.y);
    await shot("waiting", waiting);

    const unsent = await open("unsent");
    await expect(dismiss(unsent)).toHaveCount(1);
    await expect(unsent.getByRole("listitem")).toHaveCount(2);
    await shot("unsent", unsent);
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`${theme} at ${width}px: toast placement and retained history`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/notifications/notifications.html?toasts&theme=${theme}`);
    const routine = page.locator('[data-toast-region="top-end"]');
    const alerts = page.locator('[data-toast-region="top-center"]');
    await expect(routine).toContainText("Harness updates available");
    await expect(routine).toContainText("Update complete");
    await expect(alerts).toContainText("Connection interrupted");
    await expect(alerts).toContainText("Update failed");
    await expect(alerts).not.toContainText("Harness updates available");
    const routineBox = (await routine.locator("[data-toast-item]").first().boundingBox())!;
    expect(routineBox.x + routineBox.width).toBeGreaterThan(width - 30);
    if (width === 800) {
      await expect
        .poll(async () => {
          const alertBox = (await alerts.locator("[data-toast-stack]").boundingBox())!;
          const box = (await routine.locator("[data-toast-stack]").boundingBox())!;
          return box.y >= alertBox.y + alertBox.height;
        })
        .toBe(true);
    }
    for (const [name, region] of [
      ["routine", routine],
      ["alerts", alerts],
    ] as const) {
      await region.locator("[data-toast-stack]").hover();
      await expect(region.locator("[data-toast-item]").first()).toHaveAttribute(
        "data-expanded",
        "true",
      );
      await page.screenshot({
        path: `temp/verification/notice-routing/${name}-${theme}-${width}.png`,
      });
    }
    for (const region of [alerts, routine]) {
      for (const remaining of [1, 0]) {
        await region
          .locator('[data-toast-item][data-front="true"]:not([data-toast-leaving])')
          .getByRole("button", { name: "Dismiss notice", exact: true })
          .click();
        await expect(region.locator("[data-toast-item]:not([data-toast-leaving])")).toHaveCount(
          remaining,
        );
      }
    }
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "Notifications", exact: true });
    await expect(panel.locator(".notification-history-item")).toHaveCount(4);
    await expect(panel).toContainText("Grok Build: access denied");
    await expect(panel).toContainText("Claude Code: 2.1.325");
    const warning = panel
      .locator(".notification-history-item")
      .filter({ hasText: "Connection interrupted" });
    await warning.getByRole("button", { name: /Connection interrupted/ }).click();
    await expect(warning.getByRole("button", { name: "Open", exact: true })).toHaveCount(0);
    await page.screenshot({
      path: `temp/verification/screenshot-errors/history-${theme}-${width}.png`,
    });
    // Reopen without producing the same toasts again: only persisted entries can satisfy this check.
    await page.goto(`/tests/browser/notifications/notifications.html?empty&theme=${theme}`);
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    await expect(
      page
        .getByRole("dialog", { name: "Notifications", exact: true })
        .locator(".notification-history-item"),
    ).toHaveCount(4);
    await expect(page.getByRole("dialog", { name: "Notifications", exact: true })).toContainText(
      "Grok Build: access denied",
    );
  });
}

for (const { theme, width } of themeByWidth([320, 390, 800, 1280])) {
  test(`${theme} at ${width}px: compact requests and expandable history`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/notifications/notifications.html?theme=${theme}`);
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "Notifications", exact: true });
    await expect(panel.locator(".approval-toast")).toHaveCount(3);
    await expect(panel.locator(".approval-toast").first()).toHaveCSS("animation-name", "none");
    const owner = panel.locator(".notification-owner-request");
    await expect(owner).toHaveCount(1);
    await expect(owner.locator(".notification-request-title")).toHaveText("Run the release script");
    await expect(owner.locator(".notification-request-source")).toContainText(
      "Dev uygulamasının yavaş açılma nedeni",
    );
    await expect(owner).toContainText("left");
    await expect(owner.getByRole("button", { name: "Go", exact: true })).toBeVisible();
    await expect(owner.getByRole("button", { name: "Answer", exact: true })).toBeVisible();
    await expect(owner).not.toContainText("pnpm release");
    await page.screenshot({
      path: `temp/verification/2026-11-26-owner-request-row/pending-${theme}-${width}.png`,
    });
    const list = panel.locator(".notification-sheet-list");
    expect((await list.boundingBox())!.y - (await panel.boundingBox())!.y).toBeLessThan(110);
    // The sheet decides nothing in place: Answer opens the approval in a dialog.
    await expect(panel.getByRole("button", { name: "Allow", exact: true })).toHaveCount(0);
    await panel
      .locator(".approval-toast")
      .filter({ has: page.getByRole("button", { name: "Go", exact: true }) })
      .first()
      .getByRole("button", { name: "Answer", exact: true })
      .click();
    await expect(panel).toHaveCount(0);
    const answer = page.getByRole("dialog");
    await expect(answer.getByRole("button", { name: "Go", exact: true })).toBeVisible();
    await page.screenshot({
      path: `temp/verification/2026-11-26-owner-request-row/approval-dialog-${theme}-${width}.png`,
    });
    await answer.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(page.getByLabel("Fixture result")).toHaveText("fixture-1:1:allow");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    await expect(panel.locator(".approval-toast")).toHaveCount(2);
    // Every option is a header icon in one toolbar; there is no separate options popover.
    const toolbar = panel.getByRole("group", { name: "Notification options", exact: true });
    await expect(toolbar.getByRole("button", { name: "Clear all", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Notification options" })).toHaveCount(0);
    await expect(panel.getByText(/What this app announced/)).toHaveCount(0);
    // Only a problem carries a glyph; finished rows have no "Finished" label. The tone lives on
    // the icon slot.
    const failedIcon = panel.locator('.notification-history-icon[data-tone="danger"]').first();
    await expect(panel.locator(".notification-pending-card")).toBeVisible();
    await expect(failedIcon.locator("> *")).toBeVisible();
    // Requests still pending live in the pending card, not in the recent rows.
    await expect(
      panel.locator(".notification-history-item").getByText("Waiting for you"),
    ).toHaveCount(0);
    const row = panel.locator(".notification-history-item").first();
    const rowToggle = row.locator(".notification-row-toggle");
    const time = row.locator(".notification-history-time");
    await rowToggle.focus();
    const markRead = row.getByRole("button", { name: "Mark read", exact: true });
    const dismiss = row.getByRole("button", { name: "Dismiss", exact: true });
    await expect(markRead).toBeVisible();
    await expect(dismiss).toBeVisible();
    const rowTimeBounds = await time.boundingBox();
    const markReadBounds = await markRead.boundingBox();
    const dismissBounds = await dismiss.boundingBox();
    expect(rowTimeBounds!.x + rowTimeBounds!.width).toBeLessThanOrEqual(markReadBounds!.x);
    expect(markReadBounds!.x + markReadBounds!.width).toBeLessThanOrEqual(dismissBounds!.x);
    await expect(time).toHaveCSS("opacity", "1");
    await row.hover();
    await expect(time).toHaveCSS("opacity", "1");
    await row.screenshot({
      path: `temp/verification/2026-11-11-notification-center/row-${theme}-${width}.png`,
    });
    await page.keyboard.press("Enter");
    await expect(row.locator(".notification-history-path")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(row.locator(".notification-history-path")).toHaveCount(0);
    expect(await list.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    // A conversation that is gone says so in its row and keeps the panel open.
    const gone = panel.locator(".notification-history-item").filter({ hasText: "old-gone" });
    await expect(gone.locator(".notification-history-count")).toHaveText("×2");
    await gone.locator(".notification-row-toggle").click();
    await expect(gone.locator(".notification-history-arrivals li")).toHaveCount(2);
    await expect(gone.locator(".notification-history-time")).toHaveCount(0);
    await gone.getByRole("button", { name: "Open", exact: true }).click();
    await expect(page.getByText("This conversation is no longer available.")).toBeVisible();
    // One entry leaves on its own; the row is still expanded from the failed open.
    const rows = await panel.locator(".notification-history-item").count();
    await gone.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(panel.locator(".notification-history-item")).toHaveCount(rows - 1);
    await page.screenshot({
      path: `temp/verification/2026-11-11-notification-center/${theme}-${width}.png`,
    });
    const header = panel.getByRole("heading", { name: "Notifications", exact: true });
    const headerBounds = await header.boundingBox();
    const listBounds = await list.boundingBox();
    const clearTrigger = toolbar.getByRole("button", { name: "Clear all", exact: true });
    await clearTrigger.click();
    const confirmation = page.getByRole("dialog", { name: "Clear history?", exact: true });
    await expect(confirmation.getByRole("button", { name: "Clear", exact: true })).toBeVisible();
    await expect(toolbar).toBeVisible();
    expect(await header.boundingBox()).toEqual(headerBounds);
    expect(await list.boundingBox()).toEqual(listBounds);
    expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({
      path: `temp/verification/2026-11-11-notification-center/confirm-${theme}-${width}.png`,
    });
    await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(clearTrigger).toBeFocused();
    await clearTrigger.click();
    await page.keyboard.press("Escape");
    await expect(confirmation).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(clearTrigger).toBeFocused();
    const toggle = toolbar.getByRole("button", { name: "Show request popups", exact: true });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeFocused();
  });
}

test("empty state, persisted preferences and clearing history", async ({ page }) => {
  await page.goto("/tests/browser/notifications/notifications.html?empty");
  await page.getByRole("button", { name: "Notifications", exact: true }).click();
  // Nothing waits and nothing is new, but the log still lists what was announced.
  await expect(page.getByText("waiting for your answer")).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Notifications", exact: true }).getByRole("article").first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Show request popups", exact: true }).click();
  // Clearing only empties the list once the write is confirmed.
  await page.getByRole("button", { name: "Clear all", exact: true }).click();
  // A press right after the question opens is its own tail, not an answer.
  await page.waitForTimeout(400);
  await page.screenshot({
    path: "temp/verification/2026-11-11-notification-center/clear-confirm.png",
  });
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.getByText("All clear", { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Notifications", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Show request popups", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  // An empty history offers nothing to clear.
  await expect(page.getByRole("button", { name: "Clear all", exact: true })).toHaveCount(0);
});
// Neither theme nor width changes the motion contract: one run is enough.
for (const { theme, width } of themeByWidth([1280])) {
  test(`shared request motion ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(`/tests/browser/notifications/notifications.html?theme=${theme}&popup`);
    const floating = page.locator('.notification-request[data-variant="floating"]');
    await expect(floating.first()).toBeVisible();
    await expect(floating.first()).toHaveAttribute("data-enter", "down");
    await expect(floating.first()).toHaveCSS("animation-name", /(^|_)motion-enter(?:_|$)/);
    await expect(floating.first()).toHaveCSS("opacity", "1");
    await page.screenshot({
      path: `temp/verification/component-inventory-skills/requests-floating-${theme}-${width}.png`,
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(floating.first()).toHaveCSS("animation-name", "none");
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    const inline = page
      .getByRole("dialog", { name: "Notifications", exact: true })
      .locator(".notification-request");
    await expect(inline.first()).toHaveAttribute("data-variant", "row");
    await expect(inline.first()).not.toHaveAttribute("data-enter", "down");
    await expect(inline.first()).toHaveCSS("animation-name", "none");
    await page.screenshot({
      path: `temp/verification/component-inventory-skills/requests-inline-${theme}-${width}.png`,
    });
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`header options share one row ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/notifications/notifications.html?theme=${theme}`);
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    const settings = page.getByRole("group", { name: "Notification options", exact: true });
    const buttons = settings.getByRole("button");
    await expect(buttons.first()).toBeVisible();
    // The labeled toggle and the remaining toolbar buttons share one line.
    const boxes = await Promise.all((await buttons.all()).map(async (b) => b.boundingBox()));
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    for (const box of boxes) {
      expect(Math.abs(box!.y - boxes[0]!.y)).toBeLessThan(2);
      expect(Math.abs(box!.height - boxes[0]!.height)).toBeLessThan(2);
    }
    await settings.screenshot({
      path: `temp/verification/2026-11-26-notification-options/options-${theme}-${width}.png`,
    });
  });
}

// Neither theme nor width changes where the report lands: one theme is enough.
for (const theme of ["light"])
  test(`a missing conversation reports once, as a toast ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/notifications/notifications.html?theme=${theme}`);
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "Notifications", exact: true });
    const gone = panel.locator(".notification-history-item").filter({ hasText: "old-gone" });
    await gone.locator(".notification-row-toggle").click();
    await gone.getByRole("button", { name: "Open", exact: true }).click();
    await expect(page.getByText("This conversation is no longer available.")).toHaveCount(1);
    await expect(gone.getByText("This conversation is no longer available.")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Details", exact: true })).toHaveCount(0);
    await expect(panel).toBeVisible();
    await page.screenshot({
      path: `temp/verification/2026-11-26-notification-options/missing-toast-${theme}.png`,
    });
  });
