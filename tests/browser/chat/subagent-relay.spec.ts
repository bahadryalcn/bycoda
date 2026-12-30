import { expect, test } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";

for (const width of [900, 440, 320]) {
  test(`failed cards keep recovery and metrics readable at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 540 });
    await page.goto("/tests/browser/chat/subagent-relay.html?failed-cards&theme=dark");
    const cards = page.locator("[data-subagent-card]");
    await expect(cards).toHaveCount(2);
    const summary = page.locator("[data-subagent-summary] > summary");
    await expect(summary).toContainText("2 failed");
    await expect(summary).not.toContainText("0/2 done");
    const positions = await cards.evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().top),
    );
    expect(positions[0] === positions[1]).toBe(width === 900);
    if (process.env.V2_CAPTURE)
      await page.screenshot({ path: `temp/verification/subagent-layout/cards-${width}.png` });
    for (const card of await cards.all()) {
      const retry = card.locator("[data-subagent-retry]");
      await expect(retry).toBeVisible();
      await retry.click({ trial: true });
      await expect(card.locator("[data-subagent-reason]")).toContainText("Claude Code exited");
      const metrics = card.locator("[data-subagent-metrics]");
      await expect(metrics).toContainText("steps");
      await expect(metrics).not.toHaveText(/^\s*·/);
      expect(
        await metrics.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
      expect(
        await card.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs((await retry.boundingBox())!.y - (await metrics.boundingBox())!.y),
      ).toBeLessThan(12);
    }
  });
}

for (const theme of ["light", "dark"])
  for (const width of [900, 460, 320])
    test(`run header keeps two lines beside its logo ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 520 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/subagent-relay.html?state-line&theme=${theme}`);
      const running = page.locator('[data-state-line-specimen="running"]');
      await expect(running.locator("[data-subagent-model]")).toHaveText("Sonnet 5.6 Medium");
      await expect(
        page.locator('[data-state-line-specimen="other-provider"] [data-subagent-model]'),
      ).toHaveText("Sonnet 5.6 Medium · Antigravity (Personal)");
      for (const id of [
        "running",
        "back",
        "stop-failed",
        "interrupted",
        "failed",
        "no-model",
        "other-provider",
      ]) {
        const geometry = await page
          .locator(`[data-state-line-specimen="${id}"]`)
          .evaluate((node) => {
            const box = (selector: string) => node.querySelector(selector)!.getBoundingClientRect();
            const [logo, model, status, actions] = [
              "[data-provider-mark]",
              "[data-subagent-run-identity]",
              "[data-subagent-status]",
              "[data-specimen-actions]",
            ].map(box);
            return {
              oneRow: actions.top < status.bottom && actions.left >= status.right,
              twoLines: status.top >= model.bottom - 1 && status.bottom - model.top <= 44,
              besideLogo: logo.right <= model.left && Math.abs(model.left - status.left) < 1,
              fits: node.scrollWidth <= node.clientWidth,
            };
          });
        expect(geometry, id).toMatchObject({ twoLines: true, besideLogo: true, fits: true });
        // Only a Back button or a spelled-out failure moves the actions down at 320.
        if (width >= 460 || !["back", "stop-failed"].includes(id))
          expect(geometry.oneRow, id).toBe(true);
      }
      await running.locator("[data-provider-mark]").hover();
      await expect(page.getByRole("tooltip")).toHaveText(
        "Claude Code (Personal) · Sonnet 5.6 · Medium",
      );
      await page.mouse.move(0, 0);
      await expect(page.getByRole("tooltip")).toHaveCount(0);
      await page.screenshot({
        animations: "disabled",
        path: `temp/verification/subagent-header/header-${theme}-${width}.png`,
      });
    });

for (const width of [710, 390]) {
  test(`subagent transcript layout at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 600 });
    await page.emulateMedia({ reducedMotion: "reduce" });

    // T06 + T22: 3 cards fill one row at 710px, stack cleanly at 390px, running card shows Running.
    await page.goto("/tests/browser/chat/subagent-relay.html?audit&runs=3&theme=dark");
    const cards = page.locator("[data-subagent-card]");
    await expect(cards).toHaveCount(3);
    const tops = await cards.evaluateAll((nodes) =>
      nodes.map((node) => Math.round(node.getBoundingClientRect().top)),
    );
    expect(tops.filter((top) => top === tops[0])).toHaveLength(width === 710 ? 3 : 1);
    const runningCard = page.locator('[data-subagent-card][data-subagent-lifecycle="running"]');
    await expect(runningCard).toContainText("Running");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);

    // T22: long list keeps model beside title when width allows, with no overflow at 390px.
    await page.goto("/tests/browser/chat/subagent-relay.html?retention&theme=dark");
    const firstIdentity = page
      .getByTestId("retained-cards")
      .locator("[data-subagent-identity]")
      .first();
    await expect(firstIdentity).toBeVisible();
    if (width === 710) {
      const sameLine = await firstIdentity.evaluate((node) => {
        const title = node.querySelector("[data-subagent-title]")?.getBoundingClientRect();
        const meta = node.children[1]?.getBoundingClientRect();
        return Boolean(title && meta && Math.abs(title.top - meta.top) < 8);
      });
      expect(sameLine).toBe(true);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);

    // T23: identical start failures in a stack group with expandable task details.
    await page.goto("/tests/browser/chat/subagent-relay.html?start-failure&theme=dark");
    await expect(page.locator("[data-subagent-start-failure]")).toHaveText([
      "2 subagents could not start: Choose an available worktree of this project",
      "Advisor could not start: Choose an available worktree of this project",
    ]);
    const group = page.locator("[data-subagent-start-failure-group]");
    await expect(group).toHaveCount(1);
    await group.locator("summary").click();
    await expect(group.locator("[data-subagent-start-failure-item]")).toHaveText([
      "Subagent",
      "Subagent",
    ]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
  });
}

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    for (const runs of [2, 5])
      test(`waiting line opens ${runs} runs of an earlier turn ${theme} ${width}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 700 });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(
          `/tests/browser/chat/subagent-relay.html?retention&later&runs=${runs}&theme=${theme}`,
        );
        const waiting = page.locator("[data-running-subagents]");
        await expect(waiting.locator("summary")).toContainText(`Waiting for subagents: ${runs}`);
        await expect(waiting.locator("[data-subagent-card]")).toHaveCount(runs === 2 ? 2 : 0);
        const open = waiting.getByRole("button", { name: /^Open Physics table/ });
        await expect(open).toHaveCount(runs);
        await page.screenshot({
          path: `temp/verification/waiting-subagents/runs-${runs}-${theme}-${width}.png`,
        });
        await waiting.locator("summary").click();
        await expect(open).toHaveCount(0);
        await waiting.locator("summary").click();
        await open.first().click();
        await expect(page.getByRole("dialog")).toContainText("Low initial entropy");
      });

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    test(`delegated retention after completion ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/subagent-relay.html?retention&theme=${theme}`);
      const history = page.locator("[data-composer-subagents-trigger]");
      await expect(history).toHaveAttribute("aria-label", "Session subagents: 10 running of 10");
      await expect(
        page
          .getByRole("region", { name: "Turn activity" })
          .locator('[data-avatar-stack-item="active"]'),
      ).toHaveCount(3);
      await expect(
        page.getByRole("region", { name: "Turn activity" }).locator("[data-avatar-stack-overflow]"),
      ).toHaveText("+7");
      // The turn is over, yet its subagents work: the dock stays as live as a working one, and the
      // line at the end of the reply holds the only clock.
      const waitingDock = page.locator('[data-activity-dock="waiting"]');
      await expect(waitingDock.locator("[data-pacing-uncle]")).toBeVisible();
      await expect(waitingDock.locator("[data-dock-label]")).toHaveText("Waiting");
      await expect(waitingDock.locator(".activity-dock-clock")).toHaveCount(0);
      await expect(page.locator('[data-turn-activity="waiting"]')).toContainText(
        "Waiting for subagents: 10",
      );
      // Ten runs start visible and stay open while they settle.
      await expect(
        page.getByTestId("retained-cards").locator('[data-subagent-lifecycle="running"]'),
      ).toHaveCount(10);
      await expect(
        page.getByTestId("retained-cards").getByText("Running", { exact: true }),
      ).toHaveCount(10);
      await expect(
        page.getByTestId("retained-cards").getByText("Interrupted", { exact: true }),
      ).toHaveCount(0);
      // The dock lists the same runs, so the composer control steps aside while it shows.
      await expect(history).toBeHidden();
      const dock = page.getByRole("region", { name: "Turn activity" });
      await dock.locator("button[data-dock-toggle]").click();
      await expect(dock.locator("[data-dock-agent]")).toHaveCount(10);
      await page.screenshot({
        path: `temp/verification/agent-communication/background-running-${theme}-${width}.png`,
      });
      await dock.getByRole("button", { name: /^Open Physics table 2,/ }).click();
      const panel = page.getByRole("dialog");
      await expect(panel).toContainText("Low initial entropy");
      const { actual, canvas } = await panel.evaluate((element) => {
        const probe = document.createElement("span");
        probe.style.backgroundColor = "var(--ui-chat-pane-canvas)";
        element.appendChild(probe);
        const canvas = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return { actual: getComputedStyle(element).backgroundColor, canvas };
      });
      expect(actual).toBe(canvas);
      await expect(panel.locator(".popover-backdrop")).toHaveCount(0);
      // Finish while reading a child, then observe longer than one discovery interval.
      await page.evaluate(() => {
        const finish = Array.from(document.querySelectorAll("button")).find(
          (button) => button.textContent === "Finish discussion",
        );
        finish?.click();
      });
      await expect(history).toHaveAccessibleName("Session subagents: 10");
      await expect(panel).toContainText("Done");
      await page.waitForTimeout(5_500);
      await expect(panel).toBeVisible();
      await expect(panel).toContainText("Low initial entropy");
      await expect(
        page.getByTestId("retained-cards").getByRole("button", { name: /Open Physics table/ }),
      ).toHaveCount(10);
      await page.screenshot({
        path: `temp/verification/subagent-retention/sheet-${theme}-${width}.png`,
      });
      await panel.getByRole("button", { name: "Close agent panel", exact: true }).click();
      await history.click();
      const historyDock = page.locator('[data-activity-dock="history"]');
      await expect(historyDock).toBeVisible();
      await expect(historyDock.locator("[data-dock-agent]")).toHaveCount(10);
      await expect(page.locator(".popover-backdrop")).toHaveCount(0);
      await page.screenshot({
        path: `temp/verification/subagent-retention/history-${theme}-${width}.png`,
      });
      await historyDock.getByRole("button", { name: /^Open Physics table 2,/ }).click();
      await expect(panel).toContainText("Low initial entropy");
      await panel.getByRole("button", { name: "Close agent panel", exact: true }).click();
      await historyDock.locator("button[data-dock-toggle]").click();
      await expect(historyDock).toHaveCount(0);
      await expect(history).toBeVisible();
    });

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    test(`command scroll keyboard focus ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/tests/browser/chat/subagent-relay.html?theme=${theme}`);
      await page.getByRole("button", { name: "Open command" }).click();
      const dialog = page.getByRole("dialog");
      const command = dialog.getByRole("region", { name: "Command" }).locator("pre[tabindex='0']");
      const output = dialog.getByRole("region", { name: "Output" }).locator("[tabindex='0']");
      await expect(command).toContainText("echo focused-command");
      await expect(output).toContainText("command output fixture");
      const fill = await command.evaluate((node) => {
        const probe = document.createElement("span");
        probe.style.background = "var(--ui-card-surface)";
        node.appendChild(probe);
        const expected = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return { actual: getComputedStyle(node).backgroundColor, expected };
      });
      expect(fill.actual).toBe(fill.expected);
      await page.keyboard.press("Tab");
      for (const node of [command, output]) {
        await node.focus();
        const outline = await node.evaluate((element) => {
          const s = getComputedStyle(element);
          const probe = document.createElement("span");
          probe.style.outline = "1px solid var(--ui-focus-ring-color)";
          element.appendChild(probe);
          const expected = getComputedStyle(probe).outlineColor;
          probe.remove();
          return {
            width: s.outlineWidth,
            offset: s.outlineOffset,
            color: s.outlineColor,
            expected,
          };
        });
        expect(outline).toEqual({
          width: "1px",
          offset: "-1px",
          color: outline.expected,
          expected: outline.expected,
        });
      }
      await page.screenshot({
        animations: "disabled",
        path: `temp/verification/feature-controls/command-focus-${theme}-${width}.png`,
      });
    });

for (const theme of ["light", "dark"])
  for (const width of [390, 800, 1280])
    test(`dock header counts running work by kind ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const open = async (query: string) => {
        await page.goto(`/tests/browser/chat/subagent-relay.html?status-colors&${query}`);
        return page.getByRole("region", { name: "Turn activity", exact: true });
      };
      let dock = await open(`figures&theme=${theme}`);
      const figure = (key: string) => dock.locator(`[data-dock-figure="${key}"]`);
      // A waiting dock says one word; the avatar stack and figures say what runs.
      await expect(dock).toHaveAttribute("data-activity-dock", "waiting");
      await expect(dock.locator('[data-avatar-stack-item="active"]')).toHaveCount(1);
      await expect(dock.locator("[data-avatar-stack-overflow]")).toHaveText("+15");
      // Multi-digit overflow counts expand into a pill instead of clipping inside a fixed circle.
      expect(
        await dock.locator("[data-avatar-stack-overflow]").evaluate((badge) => {
          const face = badge.firstElementChild as HTMLElement | null;
          const label = face?.firstElementChild as HTMLElement | null;
          if (!face || !label) return false;
          const faceRect = face.getBoundingClientRect();
          const labelRect = label.getBoundingClientRect();
          return (
            face.scrollWidth <= face.clientWidth &&
            labelRect.left >= faceRect.left &&
            labelRect.right <= faceRect.right
          );
        }),
      ).toBe(true);
      await expect(figure("commands")).toHaveText("4");
      const word = dock.locator("[data-dock-label]");
      await expect(word).toHaveText("Waiting");
      // A narrow dock gives the word's room to the figures.
      await expect(word).toBeVisible({ visible: width > 390 });
      await figure("commands").hover();
      await expect(page.getByRole("tooltip")).toHaveText("4 commands running");
      await page.mouse.move(0, 0);
      await dock.screenshot({
        animations: "disabled",
        path: `temp/verification/activity-dock/figures-${theme}-${width}.png`,
      });

      dock = await open(`figures&asks&theme=${theme}`);
      // A subagent that waits on the user is counted apart, in the tone of its list row.
      await expect(dock).toHaveAttribute("data-activity-dock", "needs-input");
      await expect(dock.locator('[data-avatar-stack-item="active"]')).toHaveCount(1);
      await expect(dock.locator("[data-avatar-stack-overflow]")).toHaveText("+15");
      await expect(figure("waiting")).toHaveText("1");
      await expect(figure("waiting")).toHaveAttribute("data-tone", "feature");
      const tones = await dock.evaluate((node) => {
        const color = (selector: string) => getComputedStyle(node.querySelector(selector)!).color;
        return {
          waiting: color('[data-dock-figure="waiting"]'),
          stopped: color('[data-dock-figure="stopped"]'),
          failed: color('[data-dock-figure="failed"]'),
        };
      });
      expect(new Set(Object.values(tones)).size).toBe(3);
      await dock.locator("button[data-dock-toggle]").click();
      const row = dock.locator('[data-dock-agent="delegated:asks"] [data-dock-agent-status]');
      await expect(row).toHaveText("Needs input");
      // Its mark and its word both take that tone.
      expect(
        await row
          .locator("[data-tone]")
          .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).color)),
      ).toEqual([tones.waiting, tones.waiting]);
      await page.mouse.move(0, 0);
      await dock.screenshot({
        animations: "disabled",
        path: `temp/verification/activity-dock/figures-asks-${theme}-${width}.png`,
      });

      dock = await open(`completed-history&theme=${theme}`);
      await expect(figure("done")).toHaveText("5");
      await expect(dock.locator("[data-avatar-stack]")).toHaveCount(0);
      const toggle = dock.locator("[data-dock-toggle]");
      await expect(toggle).toHaveAccessibleName(/5 done/);
      await toggle.click();
      await expect(dock.locator('[data-dock-agent-state="done"]')).toHaveCount(5);
      await expect(figure("done")).toHaveText("5");
      await page.mouse.move(0, 0);
      await dock.screenshot({
        animations: "disabled",
        path: `temp/verification/activity-dock/completed-history-${theme}-${width}.png`,
      });
    });

test("a long run history renders only the rows near the viewport and still reaches its end", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await page.goto(
    "/tests/browser/chat/subagent-relay.html?status-colors&completed-history=253&theme=dark",
  );
  const dock = page.locator("[data-activity-dock]");
  await expect(dock.locator('[data-dock-figure="done"]')).toHaveText("253");
  await dock.locator("button[data-dock-toggle]").click();
  const rows = dock.locator("[data-dock-agent]");
  const first = dock.locator('[data-dock-agent="delegated:done-0"]');
  await expect(first).toBeVisible();
  expect(await rows.count()).toBeLessThan(40);
  const list = dock.locator(".activity-dock-list");
  // The scrollbar still covers the whole history.
  expect(await list.evaluate((node) => node.scrollHeight)).toBeGreaterThan(253 * 24);

  // The focused row survives the scroll, so the keyboard does not lose its place.
  await first.focus();
  await expect(async () => {
    await list.evaluate((node) => node.scrollTo(0, node.scrollHeight));
    await expect(dock.locator('[data-dock-agent="delegated:done-252"]')).toBeInViewport({
      ratio: 1,
      timeout: 500,
    });
  }).toPass();
  await expect(first).toBeFocused();
  expect(await rows.count()).toBeLessThan(40);

  // Rows passing under the pointer start no hover transition while the list moves; the hover
  // animation is back once it rests.
  await list.hover();
  await list.evaluate((node) => {
    const counts = { scrolling: 0, resting: 0 };
    Object.assign(window, { dockTransitions: counts });
    node.addEventListener("transitionrun", () => {
      counts[node.querySelector("[data-motion-still]") ? "scrolling" : "resting"] += 1;
    });
  });
  const transitions = () =>
    page.evaluate(
      () =>
        (window as unknown as { dockTransitions: { scrolling: number; resting: number } })
          .dockTransitions,
    );
  for (let step = 0; step < 12; step++) {
    await page.mouse.wheel(0, -60);
    await page.waitForTimeout(16);
  }
  expect((await transitions()).scrolling).toBe(0);
  const rested = (await transitions()).resting;
  const box = (await list.boundingBox())!;
  // Crossing several rows eases again as soon as the scroll has settled.
  await expect(async () => {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 4);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
    await expect
      .poll(async () => (await transitions()).resting, { timeout: 400 })
      .toBeGreaterThan(rested);
  }).toPass();
});

for (const theme of ["light", "dark"])
  for (const width of [390, 800, 1280])
    test(`subagent caller visual ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/subagent-relay.html?status-colors&theme=${theme}`);
      const dock = page.getByRole("region", {
        name: "Turn activity",
        exact: true,
      });
      const toggle = dock.locator("button[data-dock-toggle]");
      // The header shows marks and numbers only; their wording lives in the trigger's name.
      await expect(toggle).toHaveAccessibleName(
        /(^|\. )Background work, 1 subagent running, 1 done, 1 failed, 1 stopped, 1 interrupted\./,
      );
      const header = dock.locator("[data-activity-status-row]");
      await expect(header).not.toContainText(/running|done|failed|stopped|interrupted|background/i);
      for (const [key, tone] of [
        ["done", "muted"],
        ["failed", "danger"],
        ["stopped", "muted"],
        ["interrupted", "muted"],
      ]) {
        const figure = header.locator(`[data-dock-figure="${key}"]`);
        await expect(figure).toHaveText("1");
        await expect(figure).toHaveAttribute("data-tone", tone);
      }
      await expect(header.locator('[data-avatar-stack-item="active"]')).toHaveCount(1);
      await expect(header.locator('[data-avatar-stack-item="silent"]')).toHaveCount(0);
      await expect(header.locator("[data-avatar-stack-overflow]")).toHaveCount(0);
      // Active avatars sit with the state on the left; how the rest ended sits by the controls, on
      // one row at every width, ending at the chevron edge.
      expect(
        await header.evaluate((row) => {
          const box = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
          const frame = row.firstElementChild!.getBoundingClientRect();
          const stack = box("[data-avatar-stack]");
          const outcomes = box('[data-dock-figures="outcomes"]');
          const stop = box("[data-dock-stop-all]");
          const chevron = box("[data-dock-chevron]");
          return (
            stack.left >= frame.left &&
            outcomes.right <= stop.left &&
            stop.right <= chevron.left &&
            frame.right - chevron.right < 16 &&
            Math.abs(outcomes.top + outcomes.height / 2 - (stop.top + stop.height / 2)) < 2 &&
            Math.abs(stack.top + stack.height / 2 - (stop.top + stop.height / 2)) < 2 &&
            stack.right <= outcomes.left
          );
        }),
      ).toBe(true);
      await expect(dock.locator("[data-dock-stop-all]")).toBeVisible();
      await dock.screenshot({
        animations: "disabled",
        path: `temp/verification/activity-dock/summary-${theme}-${width}.png`,
      });
      await toggle.click();
      await expect(dock.locator("[data-dock-agent]")).toHaveCount(5);
      await expect(dock.getByRole("button", { name: "Stop all", exact: true })).toBeVisible();
      await page.mouse.move(0, 0);
      await dock.screenshot({
        animations: "disabled",
        path: `temp/verification/activity-dock/details-${theme}-${width}.png`,
      });
      const stopAll = dock.locator("[data-dock-stop-all]");
      await stopAll.click();
      await expect(stopAll).toContainText("Confirm stop");
      // The confirmation's words do not push the controls onto a second row.
      expect(
        await header.evaluate((row) => {
          const mid = (selector: string) => {
            const box = row.querySelector(selector)!.getBoundingClientRect();
            return box.top + box.height / 2;
          };
          return Math.abs(mid("[data-avatar-stack]") - mid("[data-dock-stop-all]")) < 2;
        }),
      ).toBe(true);
      await page.mouse.move(0, 0);
      await dock.screenshot({
        animations: "disabled",
        path: `temp/verification/activity-dock/armed-${theme}-${width}.png`,
      });
      await page.goto(`/tests/browser/chat/subagent-relay.html?layout&theme=${theme}`);
      await page.getByRole("button", { name: "Open reviewer", exact: true }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.screenshot({
        path: `temp/verification/sessions-callers/subagent-${theme}-${width}.png`,
      });
    });

for (const theme of ["dark", "light"]) {
  for (const width of [800, 1280]) {
    test(`compact activity identities and state icons at ${width}px ${theme}`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height: 720 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/subagent-relay.html?status-colors&theme=${theme}`);
      const dock = page.getByRole("region", {
        name: "Turn activity",
        exact: true,
      });
      await dock.locator("button[data-dock-toggle]").click();
      const rows = dock.locator("[data-dock-agent]");
      await expect(rows).toHaveCount(5);
      for (const state of ["running", "done", "failed", "stopped", "interrupted"]) {
        const row = dock.locator(`[data-dock-agent="status-${state}"]`);
        await expect(row).toHaveAttribute(
          "aria-label",
          new RegExp(
            state === "stopped" ? "Stopped by you" : state[0].toUpperCase() + state.slice(1),
          ),
        );
        await expect(row).toHaveAttribute("data-dock-agent-state", state);
        // The provider mark leads, centred on the two-line identity beside it.
        const lead = row.locator("[data-subagent-provider]");
        await expect(lead).toBeVisible();
        const geometry = await lead.evaluate((node) => {
          const icon = node.firstElementChild!.getBoundingClientRect();
          const identity = node
            .parentElement!.querySelector("[data-subagent-identity]")!
            .getBoundingClientRect();
          return {
            size: icon.width,
            beforeTitle: icon.right <= identity.left,
            centered:
              Math.abs(icon.top + icon.height / 2 - (identity.top + identity.height / 2)) <= 2,
          };
        });
        expect(geometry).toEqual({ size: 24, beforeTitle: true, centered: true });
        await expect(row.locator("[data-dock-agent-status]")).toHaveText(
          state === "stopped" ? "Stopped by you" : state[0].toUpperCase() + state.slice(1),
        );
      }
      const running = dock.locator('[data-dock-agent="status-running"]');
      const geometry = await running.evaluate((node) => {
        const model = node.querySelector("[data-subagent-identity] > span:last-child")!;
        const metrics = node.querySelector("[data-dock-agent-status]")!.getBoundingClientRect();
        const title = node.querySelector("[data-subagent-title]")!.getBoundingClientRect();
        const arrow = node.lastElementChild!;
        return {
          modelBesideTitle: model.getBoundingClientRect().left >= title.right,
          metricsClearOfTitle: metrics.left >= title.right,
          metricsBeforeArrow: metrics.right <= arrow.getBoundingClientRect().left,
          fits: node.scrollWidth <= node.clientWidth,
        };
      });
      expect(geometry).toEqual({
        modelBesideTitle: true,
        metricsClearOfTitle: true,
        metricsBeforeArrow: true,
        fits: true,
      });
      await expect(running.locator("[data-subagent-identity] > span").last()).toContainText(
        /gpt-6.1-sol/i,
      );
      await expect(running).toHaveAttribute("aria-label", /3 steps, 1 failed/);
      await running.focus();
      await expect(running).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await dock.screenshot({
        path: info.outputPath(`compact-dock-${theme}-${width}.png`),
      });
    });
  }
}

for (const theme of ["dark", "light"]) {
  for (const width of [320, 542]) {
    test(`long trail and resized composer stay within ${width}px ${theme} panel`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 500 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/tests/browser/chat/subagent-relay.html?layout");
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await page.getByRole("button", { name: "Open reviewer", exact: true }).click();
      const panel = page.getByRole("dialog");
      const nested = panel.getByRole("button", {
        name: "Open Root subagent in its own panel",
        exact: true,
      });
      await nested.scrollIntoViewIfNeeded();
      const row = await nested.boundingBox();
      const mascot = await nested.locator("svg").first().boundingBox();
      expect(mascot!.x - row!.x).toBeLessThan(20);
      await panel.getByRole("textbox").evaluate((input) => {
        input.style.height = "900px";
      });
      const send = panel.getByRole("button", { name: "Relay via main agent" });
      await send.scrollIntoViewIfNeeded();
      const bounds = await panel.boundingBox();
      const sendBounds = await send.boundingBox();
      expect(sendBounds!.y + sendBounds!.height).toBeLessThanOrEqual(bounds!.y + bounds!.height);
      const geometry = await panel.evaluate((el) => ({
        width: el.clientWidth,
        scroll: el.scrollWidth,
      }));
      expect(geometry.scroll).toBeLessThanOrEqual(geometry.width);
      await page.screenshot({ path: testInfo.outputPath("layout.png") });
      await panel.getByRole("button", { name: "Close agent panel" }).click();
      await expect(panel).toHaveCount(0);
    });
  }
}

for (const theme of ["dark", "light"]) {
  for (const width of [800, 1280]) {
    test(`expand and resize a child conversation at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 850 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/subagent-relay.html?theme=${theme}`);
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await page.getByRole("button", { name: "Open reviewer", exact: true }).click();
      const panel = page.getByRole("dialog");
      const input = panel.getByRole("textbox");
      await input.fill("Draft stays with this child.");
      const size = () => panel.evaluate((element) => element.getBoundingClientRect().width);
      const compact = await size();
      const sash = panel.getByRole("separator", { name: "Resize panel" });
      await sash.focus();
      await sash.press("ArrowLeft");
      await expect.poll(size).toBeGreaterThan(compact);
      const resized = await size();
      await panel.getByRole("button", { name: "Expand", exact: true }).click();
      await expect.poll(size).toBeGreaterThan(resized);
      await expect(input).toHaveValue("Draft stays with this child.");
      await page.screenshot({
        path: `temp/verification/subagent-message-flow/expanded-${theme}-${width}.png`,
      });
      await panel.getByRole("button", { name: "Restore", exact: true }).click();
      await expect.poll(size).toBe(resized);
      await expect(input).toHaveValue("Draft stays with this child.");
      await page.screenshot({
        path: `temp/verification/subagent-message-flow/compact-${theme}-${width}.png`,
      });
    });
  }
  for (const width of [390, 768, 1024, 1440]) {
    test(`relay at ${width}px in ${theme} theme`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 850 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/tests/browser/chat/subagent-relay.html");
      await page.evaluate(
        (value) => document.documentElement.classList.toggle("theme-light", value === "light"),
        theme,
      );
      await page.getByRole("button", { name: "Open reviewer", exact: true }).click();
      const panel = page.getByRole("dialog");
      const input = panel.getByRole("textbox");
      await input.fill("Can you explain your findings?");
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Open reviewer", exact: true })).toBeFocused();
      await page.getByRole("button", { name: "Open explorer", exact: true }).click();
      await expect(panel.getByRole("textbox")).toHaveValue("");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Open reviewer", exact: true }).click();
      await expect(input).toHaveValue("Can you explain your findings?");
      await input.press("Control+Enter");
      await expect(page.getByTestId("submission-count")).toHaveText("1");
      await expect(page.getByTestId("last-submission")).toContainText('"agentId":"agent-7"');
      await expect(input).toHaveValue("");
      await expect(panel.getByRole("status")).toContainText("Delivery is not yet confirmed");
      await expect(panel.getByRole("button", { name: "Relay via main agent" })).toBeDisabled();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      const send = await panel.getByRole("button", { name: "Relay via main agent" }).boundingBox();
      expect(send!.x).toBeGreaterThanOrEqual(0);
      expect(send!.x + send!.width).toBeLessThanOrEqual(width);
      if (width === 390 || width === 1440)
        await page.screenshot({ path: testInfo.outputPath("sheet.png") });
      await expect(panel.getByRole("button", { name: "Open main conversation" })).toHaveCount(0);
      await panel.getByRole("button", { name: "Close agent panel", exact: true }).click();
      await expect(panel).toHaveCount(0);
    });
  }
}

test("blocked shortcut and rejected submission preserve drafts", async ({ page }) => {
  for (const mode of ["blockAfterDraft", "reject"]) {
    await page.goto(`/tests/browser/chat/subagent-relay.html?${mode}`);
    await page.getByRole("button", { name: "Open reviewer", exact: true }).click();
    const input = page.getByRole("dialog").getByRole("textbox");
    await input.fill("Keep this message");
    if (mode === "blockAfterDraft") {
      await page.evaluate(() => window.dispatchEvent(new Event("block-relay")));
      await expect(input).toBeDisabled();
      await page.keyboard.press("Control+Enter");
    } else {
      await input.press("Control+Enter");
    }
    await expect(input).toHaveValue("Keep this message");
    await expect(page.getByTestId("submission-count")).toHaveText("0");
    if (mode === "reject")
      await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
        "The message was not added.",
      );
  }
});

for (const theme of ["light", "dark"])
  for (const width of [800, 1280]) {
    test(`subagent message states ${theme} ${width}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 850 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const open = async (state: string) => {
        await page.goto(`/tests/browser/chat/subagent-relay.html?${state}&theme=${theme}`);
        await page.getByRole("button", { name: "Open reviewer", exact: true }).click();
        return page.getByRole("dialog");
      };
      for (const [state, reason] of [
        ["unsupported", "This provider cannot pass messages on to its subagents."],
        ["workflow", "A workflow's subagents cannot take messages."],
        ["noAddress", "The provider did not say how to reach this subagent."],
        [
          "otherSession",
          "This subagent belongs to an earlier provider session and cannot be reached.",
        ],
        ["stopped", "You stopped this subagent, so Claude refuses messages for it."],
      ]) {
        const panel = await open(`off=${state}`);
        await expect(panel.getByRole("textbox")).toBeDisabled();
        await expect(panel.getByRole("textbox")).toHaveAccessibleDescription(reason);
        await expect(
          panel.getByText(reason, { exact: true }).and(panel.locator('[aria-hidden="true"]')),
        ).toBeVisible();
        await expect(panel.getByRole("button", { name: "Relay via main agent" })).toBeDisabled();
      }

      let panel = await open("held");
      await expect(
        panel.getByText("The main agent passes this message on. Delivery cannot be guaranteed."),
      ).toBeVisible();
      await panel.getByRole("textbox").fill("Check the shop");
      await panel.getByRole("textbox").press("Control+Enter");
      await expect(panel.getByRole("status")).toContainText("paused queue");

      panel = await open("unknown");
      const input = panel.getByRole("textbox");
      await input.fill("Check the shop");
      await input.press("Control+Enter");
      await expect(panel.getByRole("alert")).toContainText("may have been added");
      await expect(input).not.toBeEditable();
      await page.screenshot({ path: testInfo.outputPath("unknown.png") });
      const first = await page.getByTestId("last-submission").textContent();
      expect(first).toContain("messageId");
      // After a reload the same text is locked, and nothing is sent by itself.
      panel = await open("unknown");
      await expect(panel.getByRole("alert")).toContainText("may have been added");
      await expect(panel.getByRole("textbox")).toHaveValue("Check the shop");
      await expect(panel.getByRole("textbox")).not.toBeEditable();
      await expect(page.getByTestId("submission-count")).toHaveText("0");
      await page.screenshot({ path: testInfo.outputPath("unknown-after-reload.png") });
      // This page's first answer is lost too, so the check stays unknown.
      await panel.getByRole("button", { name: "Check again" }).click();
      await expect(page.getByTestId("submission-count")).toHaveText("1");
      await expect(page.getByTestId("last-submission")).toHaveText(first!);
      await panel.getByRole("button", { name: "Check again" }).click();
      await expect(panel.getByRole("status")).toContainText("Delivery is not yet confirmed");
      await expect(page.getByTestId("submission-count")).toHaveText("2");
      await expect(page.getByTestId("message-ids")).toHaveText("1");
      await expect(input).toHaveValue("");

      // Another window settled the saved request, so a check sends nothing.
      panel = await open("unknown");
      await panel.getByRole("textbox").fill("Check the shop");
      await panel.getByRole("textbox").press("Control+Enter");
      await expect(panel.getByRole("alert")).toContainText("may have been added");
      await page.evaluate(() => sessionStorage.removeItem("fixture-relay"));
      await panel.getByRole("button", { name: "Check again" }).click();
      await expect(panel.getByRole("status")).toContainText("Another window already settled");
      await expect(page.getByTestId("submission-count")).toHaveText("1");
      await page.screenshot({ path: testInfo.outputPath("settled-elsewhere.png") });
    });
  }

for (const theme of ["light", "dark"])
  for (const width of [800, 1280]) {
    test(`unconfirmed queued subagent message ${theme} ${width}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 600 });
      await page.goto(`/tests/browser/chat/subagent-relay.html?queue-review&theme=${theme}`);
      await expect(page.getByText("This message may have been delivered.")).toBeVisible();
      // The row reads "Message for Reviewer · Check the shop": the owner's own text, nothing else.
      const row = page.locator('[data-queue-notice="row"]');
      await expect(
        row.getByText("Message for Reviewer · Check the shop", { exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Mark as delivered" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Discard", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Send again" })).toHaveCount(0);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
      await page.screenshot({ path: testInfo.outputPath("unconfirmed-row.png") });
    });
  }

for (const theme of ["light", "dark"])
  for (const width of [800, 1280]) {
    test(`subagent start failures ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 600 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/subagent-relay.html?start-failure&theme=${theme}`);
      const lines = page.locator("[data-subagent-start-failure]");
      await expect(lines).toHaveText([
        "2 subagents could not start: Choose an available worktree of this project",
        "Advisor could not start: Choose an available worktree of this project",
      ]);
      const failureGroup = page.locator("[data-subagent-start-failure-group]");
      await expect(failureGroup).toHaveCount(1);
      await failureGroup.locator("summary").click();
      await expect(failureGroup.locator("[data-subagent-start-failure-item]")).toHaveText([
        "Subagent",
        "Subagent",
      ]);
      await failureGroup.locator("summary").click();
      // Closed, only the run that failed stays under the summary line.
      await page.locator("[data-subagent-summary] > summary").click();
      await expect(page.locator("[data-subagent-card]")).toHaveCount(1);
      await page.locator("[data-subagent-summary] > summary").click();
      await expect(page.locator("[data-subagent-card]")).toHaveCount(2);
      await expect(page.getByRole("button", { name: /^Details/ })).toHaveCount(0);
      await expect(page.locator("[data-subagent-reason]").last()).toHaveText("Model unavailable");
      await page.screenshot({
        path: `temp/verification/subagent-start-failure/${theme}-${width}.png`,
      });
    });

    test(`shared subagent label interaction ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/subagent-relay.html?inline-status&theme=${theme}`);
      // Each subagent row is a direct open trigger (opens tab or sheet; never expands inline).
      const row = page.locator("button[data-subagent-open]").first();
      await expect(row).toBeVisible();
      await row.hover();
      await page.screenshot({
        path: `temp/verification/session-last-interactions/subagent-${theme}-${width}.png`,
      });
    });
  }

for (const theme of ["light", "dark"])
  for (const width of [1280, 800])
    test(`subagent group layout by run count ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      // Cards fill whole rows (2, 3, 2×2, 3×2); one, five and more are full-width rows.
      const cardColumns: Record<number, number | undefined> = {
        1: undefined,
        2: 2,
        3: 3,
        4: 2,
        5: undefined,
        6: 3,
        7: undefined,
      };
      for (const [count, columns] of Object.entries(cardColumns)) {
        await page.goto(
          `/tests/browser/chat/subagent-relay.html?audit&runs=${count}&theme=${theme}`,
        );
        const cards = page.locator("[data-subagent-card]");
        const list = page.locator("[data-subagent-list]");
        const summary = page.locator("[data-subagent-summary] > summary");
        await expect(page.getByText("The runs are underway", { exact: false })).toBeVisible();
        await expect(summary).toHaveCount(Number(count) > 1 ? 1 : 0);
        if (Number(count) > 1) {
          await expect(summary).toContainText(/\d+\/\d+ done/);
          await expect(summary).toHaveAttribute("aria-expanded", "true");
        }
        if (columns) {
          await expect(cards).toHaveCount(Number(count));
          await expect(list).toHaveCount(0);
          const tops = await cards.evaluateAll((all) =>
            all.map((card) => Math.round(card.getBoundingClientRect().top)),
          );
          expect(tops.filter((top) => top === tops[0])).toHaveLength(columns);
        } else {
          await expect(list.locator("[data-subagent-state]")).toHaveCount(Number(count));
          await expect(cards).toHaveCount(0);
          if (count === "1") {
            // A lone run is one step row: its mark on the prose edge, one line tall, no frame.
            const mark = await list
              .locator("[data-subagent-state] > :first-child")
              .evaluate((node) => Math.round(node.getBoundingClientRect().left));
            const prose = await page
              .getByText("The runs are underway", { exact: false })
              .evaluate((node) => Math.round(node.getBoundingClientRect().left));
            expect(Math.abs(mark - prose)).toBeLessThanOrEqual(1);
            const height = await list.evaluate((node) => node.getBoundingClientRect().height);
            expect(height).toBeLessThanOrEqual(32);
          }
        }
        await page.screenshot({
          path: `temp/verification/subagent-group-layout/runs-${count}-${theme}-${width}.png`,
        });
      }
    });

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`subagent audit display ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1100 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/chat/subagent-relay.html?audit&theme=${theme}`);
    // Queue: results waiting for the main agent are not owner messages; the activity dock
    // shows those runs, so the queue lists nothing while it drains normally.
    await expect(page.getByText(/subagent results? waiting/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Remove queued message" })).toHaveCount(0);
    // Claude Code's built-in advisor: one step that opens its advice in the side panel.
    const advisor = page.locator("[data-advisor-row]").filter({ hasText: "Fable 5.2" });
    await expect(advisor).toContainText("Consulted Fable 5.2");
    await expect(advisor.locator('[data-advisor-status="done"]')).toBeVisible();
    await expect(advisor).not.toContainText("Failed");
    await expect(advisor.locator("img")).toBeVisible();
    // The advice is not under the row; it opens in the panel.
    await expect(page.getByText("Re-run the failed migration check", { exact: false })).toHaveCount(
      0,
    );
    // The row's icon sits on the prose edge, like the activity steps around it.
    const iconLeft = await advisor
      .locator("img")
      .evaluate((node) => Math.round(node.getBoundingClientRect().left));
    const proseLeft = await page
      .getByText("Two of three suites are in", { exact: false })
      .evaluate((node) => Math.round(node.getBoundingClientRect().left));
    expect(Math.abs(iconLeft - proseLeft)).toBeLessThanOrEqual(1);
    await advisor.screenshot({
      path: `temp/verification/advisor/completed-row-${theme}-${width}.png`,
    });
    // An advisor consulted on another provider reads the same, and opens its own run.
    const delegatedAdvisor = page.locator("[data-advisor-row]").filter({ hasNotText: "Fable 5.2" });
    await expect(delegatedAdvisor).toHaveCount(1);
    await expect(delegatedAdvisor).toContainText("Consulted");
    await expect(delegatedAdvisor.locator("[data-advisor-open]")).toBeVisible();
    const delegatedIconLeft = await delegatedAdvisor
      .locator("img")
      .evaluate((node) => Math.round(node.getBoundingClientRect().left));
    const cardsLeft = await page
      .locator("[data-subagent-cards]")
      .evaluate((node) => Math.round(node.getBoundingClientRect().left));
    expect(Math.abs(delegatedIconLeft - cardsLeft)).toBeLessThanOrEqual(1);
    // The reply owns the gutter: the cards span the prose column, no narrower.
    expect(Math.abs(cardsLeft - proseLeft)).toBeLessThanOrEqual(1);
    await expect(page.locator("[data-subagent-card]")).toHaveCount(3);
    await advisor.locator("[data-advisor-open]").click();
    const panel = page.getByRole("dialog", { name: "Advisor: Fable 5.2" });
    await expect(
      panel.getByText("Re-run the failed migration check", { exact: false }),
    ).toBeVisible();
    await page.screenshot({
      path: `temp/verification/advisor/panel-${theme}-${width}.png`,
    });
    await panel.getByRole("button", { name: "Close agent panel" }).click();
    await expect(panel).toHaveCount(0);
    // The dock lists both advisors beside the runs, without counting them.
    const turnDock = page.getByRole("region", { name: "Turn activity" });
    await turnDock.locator("button[data-dock-toggle]").click();
    await expect(turnDock.locator('[data-dock-agent-kind="advisor"]')).toHaveCount(1);
    await expect(turnDock.locator("[data-subagent-advisor]")).toHaveCount(2);
    await turnDock.screenshot({
      path: `temp/verification/advisor/dock-${theme}-${width}.png`,
    });
    await turnDock.locator("button[data-dock-toggle]").click();
    // Transcript: a completion folds into its card, which opens the run and never expands
    // inline; a notice without a card stays a disclosure.
    const benchmark = page
      .locator("[data-subagent-card]")
      .getByRole("button", { name: "Open Benchmark review in its own panel" });
    await expect(benchmark).toHaveCount(1);
    await expect(benchmark).not.toHaveAttribute("aria-expanded");
    await expect(page.getByText("Result from Benchmark review")).toHaveCount(0);
    const orphan = page.getByText("Result from Archived explorer");
    await expect(orphan).toBeVisible();
    await orphan.click();
    await expect(page.getByText("No card remains for this run.")).toBeVisible();
    await expect(page.getByText("Subagent completion:")).toHaveCount(0);
    // Failed child: error text and Retry.
    await expect(
      page.getByText("Provider rejected the request: context length exceeded."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(1);
    // Round badge on the running second round.
    await expect(page.getByText("Round 2").first()).toBeVisible();
    // The call that failed before any child existed is a failed card without Retry.
    await expect(page.getByText("Model grok:grok-4.6 is unavailable for subagents.")).toBeVisible();
    // The dock counts the carded children and lists no row of its own.
    await expect(
      page.getByRole("region", { name: "Turn activity" }).locator("[data-avatar-stack]"),
    ).toBeVisible();
    await page.screenshot({
      path: `temp/verification/subagent-audit/audit-${theme}-${width}.png`,
    });
  });

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    test(`advisor working with visible advice ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(
        `/tests/browser/chat/subagent-relay.html?audit&advisor-pending&theme=${theme}`,
      );
      const advisor = page.locator("[data-advisor-row]").filter({ hasText: "Fable 5.2" });
      await expect(advisor.locator("img")).toBeVisible();
      await expect(advisor).toContainText("Consulting Fable 5.2…");
      await expect(advisor.locator('[class*="sweepClip"]')).toHaveCount(1);
      await advisor.screenshot({
        path: `temp/verification/advisor/working-row-${theme}-${width}.png`,
      });
      // Advice that already streamed in opens while the advisor still works.
      await advisor.locator("[data-advisor-open]").click();
      await expect(
        page
          .getByRole("dialog", { name: "Advisor: Fable 5.2" })
          .getByText("Re-run the failed migration check", { exact: false }),
      ).toBeVisible();
      await page.screenshot({ path: `temp/verification/advisor/working-${theme}-${width}.png` });
    });

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    test(`advisor whose advice the provider kept back ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(
        `/tests/browser/chat/subagent-relay.html?audit&advisor-hidden&theme=${theme}`,
      );
      const advisor = page.locator("[data-advisor-row]").filter({ hasText: "Fable 5.2" });
      await expect(advisor).toHaveAttribute("data-advisor-state", "done");
      await expect(advisor).toContainText("Consulted Fable 5.2");
      await expect(advisor).not.toContainText("Advice not shared by the provider");
      await expect(advisor.locator("button")).toHaveCount(0);
      await advisor.screenshot({
        path: `temp/verification/advisor-completion/after-${theme}-${width}.png`,
      });
      const dock = page.getByRole("region", { name: "Turn activity" });
      await dock.locator("button[data-dock-toggle]").click();
      const dockAdvisor = dock.locator('[data-dock-agent="advisor-call"]');
      await expect(dockAdvisor).toHaveAttribute("data-dock-agent-state", "done");
      await expect(dockAdvisor).toBeDisabled();
      await expect(dockAdvisor).not.toContainText("Advice not shared by the provider");
      await dockAdvisor.screenshot({
        path: `temp/verification/advisor-completion/dock-${theme}-${width}.png`,
      });
    });

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    test(`advisor that got no answer ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(
        `/tests/browser/chat/subagent-relay.html?audit&advisor-unanswered&theme=${theme}`,
      );
      const advisor = page.locator("[data-advisor-row]").filter({ hasText: "Fable 5.2" });
      await expect(advisor).toContainText("Skipped");
      await expect(advisor).not.toContainText("Interrupted");
      await expect(advisor.locator("button")).toHaveCount(0);
      await advisor.screenshot({
        path: `temp/verification/advisor/unanswered-row-${theme}-${width}.png`,
      });
    });

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    test(`a subagent's own subagents ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/subagent-relay.html?nested&theme=${theme}`);
      const dock = page.getByRole("region", { name: "Turn activity" });
      await dock.locator("button[data-dock-toggle]").click();
      // Only the direct child is a dock row; its own runs are counted and their wait shows.
      await expect(dock.locator("[data-dock-agent]")).toHaveCount(1);
      const row = dock.getByRole("button", { name: /^Open Release audit,/ });
      await expect(row).toContainText("Subagents: 2");
      await expect(row).toContainText("Needs input");
      await page.screenshot({
        path: `temp/verification/nested-subagents/dock-${theme}-${width}.png`,
      });
      await row.click();
      const panel = page.getByRole("dialog");
      const list = panel.locator("[data-nested-subagents]");
      await expect(list.locator("[data-nested-subagent]")).toHaveCount(2);
      await expect(list.getByRole("button", { name: /^Open Migration dry run,/ })).toContainText(
        "Needs input",
      );
      // The finished one survives the idle detach through its parent.
      await expect(list.getByRole("button", { name: /^Open Changelog check,/ })).toBeVisible();
      await page.screenshot({
        path: `temp/verification/nested-subagents/sheet-${theme}-${width}.png`,
      });
      await list.getByRole("button", { name: /^Open Migration dry run,/ }).click();
      await expect(panel).toContainText("Migration dry run: working through it.");
      await expect(panel.locator("[data-nested-subagents]")).toHaveCount(0);
      await page.screenshot({
        path: `temp/verification/nested-subagents/grandchild-${theme}-${width}.png`,
      });
      await panel.getByRole("button", { name: "Back", exact: true }).click();
      await expect(panel).toContainText("Release audit: working through it.");
      await expect(panel.locator("[data-nested-subagent]")).toHaveCount(2);
      await list.getByRole("button", { name: /^Open Changelog check,/ }).click();
      await expect(panel).toHaveAccessibleName("Subagent: Changelog check");
      await expect(panel.getByText("37", { exact: true })).toBeVisible();
      await expect(
        panel.getByRole("textbox", { name: "Message for Changelog check" }),
      ).toBeVisible();
      await panel.getByRole("button", { name: "Expand", exact: true }).click();
      await page.screenshot({
        path: `temp/verification/subagent-message-flow/nested-expanded-${theme}-${width}.png`,
      });
      await panel.getByRole("button", { name: "Back", exact: true }).click();
      await expect(panel).toHaveAccessibleName("Subagent: Release audit");
    });
for (const theme of ["light", "dark"] as const) {
  for (const width of [800, 1280]) {
    test(`Workflow subagent phases and transcripts ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 850 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/subagent-relay.html?workflow&theme=${theme}`);
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await page.getByRole("button", { name: /Background work.*Show list/ }).click();
      await expect(page.getByText("Workflow, Research", { exact: true })).toBeVisible();
      await expect(page.getByText("Workflow, Review", { exact: true })).toBeVisible();
      await page.screenshot({
        path: `temp/verification/subagent-visibility/workflow-running-${theme}-${width}.png`,
      });
      await page.getByRole("button", { name: "Finish fixture workflow" }).click();
      await page.getByRole("button", { name: "Session subagents: 2", exact: true }).click();
      await expect(page.getByText("Workflow · Research", { exact: true })).toBeVisible();
      await expect(page.getByText("Workflow · Review", { exact: true })).toBeVisible();
      await page.screenshot({
        path: `temp/verification/subagent-visibility/workflow-history-${theme}-${width}.png`,
      });
      await page.getByRole("button", { name: /Open Research agent.*Done/ }).click();
      const panel = page.getByRole("dialog");
      await expect(panel.getByText("Research transcript fixture")).toBeVisible();
      await expect(panel.getByRole("button", { name: /Stop|Relay/ })).toHaveCount(0);
      await page.screenshot({
        path: `temp/verification/subagent-visibility/workflow-transcript-${theme}-${width}.png`,
      });
    });
  }
}

for (const theme of ["light", "dark"])
  for (const width of [320, 800, 1280])
    test(`delegated conversation timeline ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/chat/subagent-relay.html?timeline&theme=${theme}`);
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      const panel = page.getByRole("dialog");
      // Latest round open with the reply. Pending and failed inputs have no receiving round.
      const latest = panel.locator("[data-timeline-input='t-m3']");
      await expect(latest).toContainText("Message");
      await expect(latest).toContainText("Queue");
      await expect(latest).toContainText("Submitted");
      const failed = panel.locator("[data-timeline-input='t-failed']");
      await expect(failed).toContainText("Failed");
      await expect(failed).toContainText("Host restarted before dispatch");
      const queued = panel.locator("[data-timeline-input^='t-q']");
      await expect(queued).toHaveCount(3);
      for (const [index, name] of ["Queue A", "Queue B", "Queue C"].entries()) {
        await expect(queued.nth(index)).toContainText(name);
        await expect(queued.nth(index)).toContainText("Queued");
        await expect(
          queued.nth(index).locator("xpath=ancestor::*[@data-timeline-round]"),
        ).toHaveCount(0);
      }
      await expect(panel).toContainText("sıradaki deneme mesajını aldım.");
      // Earlier rounds on demand, in order, with the sent text verbatim.
      const second = panel.locator("details[data-timeline-round='2']");
      await expect(second).toHaveCount(1);
      await second.locator("summary").click();
      const sent = panel.locator("[data-timeline-input='t-m2']");
      await expect(sent).toContainText("You");
      await expect(sent).toContainText("Auto · Queue");
      await expect(sent).toContainText("Accepted");
      await expect(sent).toContainText("**not bold**");
      await expect(sent.locator("strong")).toHaveCount(0);
      await expect(panel).toContainText("Answer to the");
      // Long unbroken text wraps inside the panel; nothing scrolls sideways.
      const geometry = await panel.evaluate((el) => ({
        width: el.clientWidth,
        scroll: el.scrollWidth,
        trail: (() => {
          const trail = el.querySelector<HTMLElement>("[data-subagent-trail]");
          return trail ? trail.scrollWidth - trail.clientWidth : 0;
        })(),
      }));
      expect(geometry.scroll).toBeLessThanOrEqual(geometry.width);
      expect(geometry.trail).toBeLessThanOrEqual(1);
      // Opened state survives a re-render of the same run.
      await expect(second).toHaveAttribute("open", "");
      await page.screenshot({
        path: `temp/verification/subagent-message-flow/timeline-${theme}-${width}.png`,
      });
      await queued.last().scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `temp/verification/subagent-message-flow/queue-${theme}-${width}.png`,
      });
    });
