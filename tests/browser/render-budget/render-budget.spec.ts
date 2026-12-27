import { test, expect } from "@playwright/test";
import { testRenderBudgets } from "./budget-tests";
import type { SessionGoal } from "../../../src/features/sessions/model/providerGoal";

testRenderBudgets("shell.html");

test("composer keeps committed authority and restores the latest draft after remount", async ({
  page,
}) => {
  await page.goto("/tests/browser/render-budget/shell.html");
  const box = page.locator("textarea").first();
  const draft = "Korunan taslak 👩🏽‍💻 — مسودة محفوظة";
  await box.fill(draft);
  const authority = () => page.evaluate(() => window.__shell.draftAuthority());
  await expect.poll(authority).toEqual({
    draft,
    committedDraftPresent: true,
    composerText: draft,
    cachedDraft: draft,
    current: true,
  });
  const previousBox = await box.elementHandle();
  expect(previousBox).not.toBeNull();
  await page.evaluate(() => window.__shell.remountPane());
  // The restored value is identical on both mounts: wait for real DOM retirement
  // before editing, rather than accidentally filling the pane being removed.
  await expect.poll(() => previousBox!.evaluate((element) => element.isConnected)).toBe(false);
  await previousBox!.dispose();
  await expect(box).toHaveValue(draft);
  await box.fill(`${draft}\nNext edit`);
  await expect.poll(authority).toMatchObject({
    draft: `${draft}\nNext edit`,
    committedDraftPresent: true,
    composerText: `${draft}\nNext edit`,
    cachedDraft: `${draft}\nNext edit`,
    current: true,
  });
});

test("native Goal states preserve drafts and long objectives remain readable", async ({
  page,
  browser,
}, testInfo) => {
  await page.goto("/tests/browser/render-budget/shell.html?provider=codex&turns=2&visual=1");
  await page.waitForFunction(() => "__shell" in window);
  const box = page.locator("textarea").first();
  const draft = "Uzun hedef değişirken korunan taslak 👩🏽‍💻 مسودة";
  await box.fill(draft);
  const goal = page.locator("[data-provider-goal]");
  const objective = "Hesabı, seçili modeli ve sonucu doğrula 👨‍👩‍👧‍👦 مرحبا ".repeat(160);
  const setGoal = (status: SessionGoal["status"], ownerId = "native-goal-owner") =>
    page.evaluate(
      ({ status, objective, ownerId }) =>
        window.__shell.providerGoal(
          {
            provider: "codex",
            providerSessionId: "native-goal-owner",
            status,
            objective,
          },
          ownerId,
        ),
      { status, objective, ownerId },
    );
  for (const status of [
    "active",
    "paused",
    "blocked",
    "usageLimited",
    "budgetLimited",
    "complete",
  ] as const) {
    await setGoal(status);
    await expect(goal).toHaveAttribute("data-provider-goal", status);
    await expect(box).toHaveValue(draft);
    // The compact Goal control keeps the long objective in its popover, not in the stack.
    await expect(goal).not.toContainText(objective);
    await goal.click();
    const details = page.getByRole("dialog", { name: "Goal", exact: true });
    await expect(details).toContainText(objective);
    await expect(box).toHaveValue(draft);
    await details.press("Escape");
    await expect(details).toHaveCount(0);
  }
  await setGoal("active", "different-native-owner");
  await expect(goal).toHaveCount(0);
  await expect(box).toHaveValue(draft);
  await setGoal("blocked");
  await goal.focus();
  await goal.press("Enter");
  await expect(goal).toHaveAttribute("aria-expanded", "true");
  const details = page.getByRole("dialog", { name: "Goal", exact: true });
  await expect(details).toContainText(objective);
  // A long objective scrolls inside the popover instead of leaving the viewport.
  const detailsBox = await details.boundingBox();
  expect(detailsBox).not.toBeNull();
  expect(detailsBox!.y).toBeGreaterThanOrEqual(0);
  expect(detailsBox!.y + detailsBox!.height).toBeLessThanOrEqual(page.viewportSize()!.height + 1);
  await expect(box).toHaveValue(draft);
  await details.press("Escape");
  await expect(goal).toHaveAttribute("aria-expanded", "false");
  await expect(goal).toBeFocused();

  for (const width of [1280, 800])
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(({ theme }) => window.__shell.appearance(theme, "tr", false), { theme });
      await expect(box).toHaveValue(draft);
      const headerBox = await goal.boundingBox();
      const paneBox = await page.locator("[data-session-body]").boundingBox();
      const composerBox = await box.boundingBox();
      expect(headerBox).not.toBeNull();
      expect(paneBox).not.toBeNull();
      expect(composerBox).not.toBeNull();
      // The Goal docks in the composer notice stack: it stays inside the pane, above the
      // draft, and a long objective stays in the popover instead of taking over the transcript.
      expect(headerBox!.y).toBeGreaterThanOrEqual(paneBox!.y);
      expect(headerBox!.y + headerBox!.height).toBeLessThanOrEqual(composerBox!.y + 1);
      expect(headerBox!.x).toBeGreaterThanOrEqual(paneBox!.x);
      expect(headerBox!.x + headerBox!.width).toBeLessThanOrEqual(paneBox!.x + paneBox!.width + 1);
      expect(headerBox!.height).toBeLessThan(paneBox!.height / 2);
      await page.screenshot({ path: testInfo.outputPath(`native-goal-${theme}-${width}.png`) });
    }
  await page.evaluate(() => window.__shell.appearance("dark", "tr", true));
  await expect(box).toHaveValue(draft);
  await page.screenshot({ path: testInfo.outputPath("native-goal-dark-800-rtl.png") });
  // 800 physical pixels at 200%: 400 CSS pixels and two physical pixels per CSS pixel.
  // This is viewport/DPR emulation, not a claim about an installed app's browser zoom.
  const zoomContext = await browser.newContext({
    viewport: { width: 400, height: 400 },
    deviceScaleFactor: 2,
  });
  try {
    const zoomPage = await zoomContext.newPage();
    await zoomPage.goto("/tests/browser/render-budget/shell.html?provider=codex&turns=2&visual=1");
    await zoomPage.waitForFunction(() => "__shell" in window);
    await zoomPage.evaluate(
      async ({ objective }) => {
        await window.__shell.appearance("dark", "tr", true);
        window.__shell.providerGoal(
          {
            provider: "codex",
            providerSessionId: "native-goal-owner",
            status: "blocked",
            objective,
          },
          "native-goal-owner",
        );
      },
      { objective },
    );
    expect(await zoomPage.evaluate(() => ({ width: innerWidth, scale: devicePixelRatio }))).toEqual(
      { width: 400, scale: 2 },
    );
    const zoomBox = zoomPage.locator("textarea").first();
    await zoomBox.fill(draft);
    const zoomGoal = zoomPage.locator("[data-provider-goal]");
    // The compact Goal control opens its details popover from the keyboard and closes on Escape.
    await zoomGoal.focus();
    await zoomGoal.press("Enter");
    await expect(zoomGoal).toHaveAttribute("aria-expanded", "true");
    await zoomPage.getByRole("dialog", { name: "Hedef", exact: true }).press("Escape");
    await expect(zoomGoal).toHaveAttribute("aria-expanded", "false");
    await expect(zoomBox).toHaveValue(draft);
    const send = zoomPage.getByRole("button", { name: /^Gönder/ });
    await send.focus();
    await expect(send).toBeFocused();
    const composer = zoomPage.locator("[data-session-composer]");
    const body = zoomPage.locator("[data-session-body]");
    // Focus keeps Send in view and never moves the transcript. Whether Goal and Send also share the
    // view depends on the system font, so Goal is reached by scrolling when it is not.
    await expect(send).toBeInViewport({ ratio: 1 });
    expect(await body.evaluate((node) => node.scrollTop)).toBe(0);
    await zoomGoal.scrollIntoViewIfNeeded();
    await expect(zoomGoal).toBeInViewport({ ratio: 1 });
    await send.scrollIntoViewIfNeeded();
    await expect(send).toBeInViewport({ ratio: 1 });
    expect(await body.evaluate((node) => node.scrollTop)).toBe(0);
    await zoomPage.screenshot({
      path: testInfo.outputPath("native-goal-dark-800-rtl-200pct-equivalent.png"),
      scale: "device",
    });
    // At minimal height Send may already fit. Both controls must remain reachable
    // by keyboard even when their combined height exceeds the dock.
    await zoomPage.setViewportSize({ width: 400, height: 200 });
    await composer.evaluate((node) => {
      node.scrollTop = 0;
    });
    await zoomGoal.focus();
    await expect(zoomGoal).toBeFocused();
    await expect(zoomGoal).toBeInViewport({ ratio: 1 });
    await send.focus();
    await expect(send).toBeFocused();
    await expect(send).toBeInViewport({ ratio: 1 });
    await expect(zoomBox).toHaveValue(draft);
    expect(await body.evaluate((node) => node.scrollTop)).toBe(0);
    // The Goal lives in the scrolling composer stack and stays reachable by scrolling back up.
    await zoomGoal.scrollIntoViewIfNeeded();
    await expect(zoomGoal).toBeInViewport({ ratio: 1 });
    // ...and back down: scrolling alone, without focus, reaches Send again.
    await send.scrollIntoViewIfNeeded();
    await expect(send).toBeInViewport({ ratio: 1 });
    expect(await body.evaluate((node) => node.scrollTop)).toBe(0);
  } finally {
    await zoomContext.close();
  }
});
