import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";
import { attachWorkImage } from "../tasks/workPromptFiles";

const PAGE = "/tests/browser/automations/automations.html";
for (const width of [800, 1280]) {
  for (const theme of ["light", "dark"]) {
    test(`workflow history filters ${width} ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`${PAGE}?empty`);
      await setTheme(page, theme === "light");
      const start = page.getByRole("button", { name: "New automation", exact: true });
      await expect(start).toBeVisible();
      await expect(page.locator(".automation-page-header")).toHaveCount(0);
      await expect(page.getByRole("list", { name: "How it works" })).toHaveCount(0);
      await page.screenshot({
        path: `temp/verification/workflow-desk/automations-${theme}-${width}.png`,
      });
      await page.getByRole("button", { name: "AI assistant", exact: true }).click();
      const assistant = page.getByRole("dialog", { name: "AI assistant", exact: true });
      await expect(assistant.locator("[data-workflow-prompt] [data-prompt-toolbar]")).toBeVisible();
      await attachWorkImage(assistant.locator("[data-workflow-prompt]"));
      await page.screenshot({
        path: `temp/verification/workflow-desk/assistant-${theme}-${width}.png`,
      });
      await page.keyboard.press("Escape");
      await expect(assistant).toBeHidden();
      await start.click();
      const editor = page.getByRole("dialog", { name: "New automation", exact: true });
      await expect(editor.getByRole("button", { name: "AI assistant", exact: true })).toBeVisible();
      await expect(page.locator("[data-workflow-prompt] [data-prompt-toolbar]")).toBeVisible();
      await attachWorkImage(editor.locator("[data-workflow-prompt]"));
      await page.screenshot({
        path: `temp/verification/workflow-desk/automation-form-${theme}-${width}.png`,
      });
      await page.getByRole("radio", { name: "Steps", exact: true }).click();
      await expect(editor.getByRole("button", { name: "Files for all steps" })).toBeEnabled();
      await expect(page.locator("[data-workflow-prompt] textarea")).toHaveAttribute(
        "maxlength",
        "32000",
      );
      await attachWorkImage(editor.locator("[data-workflow-prompt]"), "drop");
      await expect(editor.getByRole("button", { name: "Remove reference.png" })).toHaveCount(2);
      const detail = editor.locator("[data-workflow-prompt] textarea");
      await detail.fill("Review the latest builds\nUse the attached checklist.");
      const title = editor.getByRole("textbox", { name: "Step title" });
      await expect(title).toHaveAttribute("placeholder", "Review the latest builds");
      await expect(editor.getByRole("textbox", { name: "Automation name" })).toHaveAttribute(
        "placeholder",
        "Review the latest builds",
      );
      await editor.getByRole("button", { name: "Add decision", exact: true }).click();
      await expect(detail).toHaveAttribute("maxlength", "2000");
      await detail.fill("Approve deployment?");
      await expect(editor.getByRole("textbox", { name: "Decision title" })).toHaveAttribute(
        "placeholder",
        "Approve deployment?",
      );
      await editor.getByRole("button", { name: "Add step", exact: true }).click();
      await detail.fill("Publish release notes");
      await expect(editor.getByRole("textbox", { name: "Automation name" })).toHaveAttribute(
        "placeholder",
        "Review the latest builds · Publish release notes",
      );
      const flow = editor.getByRole("list", { name: "Steps", exact: true });
      await expect(flow.getByRole("listitem")).toHaveCount(3);
      await flow.getByRole("button", { name: /^Step 1, Review/ }).click();
      await expect(detail).toHaveValue("Review the latest builds\nUse the attached checklist.");
      await expect(editor.getByRole("button", { name: "Remove reference.png" })).toHaveCount(2);
      await page.screenshot({
        path: `temp/verification/workflow-desk/automation-steps-${theme}-${width}.png`,
      });
      const grip = flow.getByRole("button", { name: /Reorder in Step 1/ });
      await grip.press("Alt+ArrowDown");
      await expect(flow.getByRole("button", { name: /^Step 2, Review/ })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await editor.getByRole("button", { name: "Remove step", exact: true }).click();
      await expect(flow.getByRole("listitem")).toHaveCount(2);
      await expect(editor.getByRole("button", { name: "Remove reference.png" })).toHaveCount(1);
      await editor.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(flow.getByRole("listitem")).toHaveCount(3);
      await expect(editor.getByRole("button", { name: "Remove reference.png" })).toHaveCount(2);
      await expect(detail).toHaveValue("Review the latest builds\nUse the attached checklist.");
      await expect(editor.locator("[data-workflow-prompt]")).toHaveCount(1);
      expect(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const source = flow.getByRole("button", { name: /Reorder in Step 2/ });
      await source.dragTo(grip);
      await expect(flow.getByRole("button", { name: /^Step 1, Review/ })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      if (width === 800) {
        await page.setViewportSize({ width: 390, height: 820 });
        await expect(detail).toBeVisible();
        expect(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.screenshot({
          path: `temp/verification/workflow-desk/automation-steps-${theme}-390.png`,
        });
        await page.setViewportSize({ width, height: 820 });
      }
      await page.goto(`${PAGE}?runs=mixed`);
      await setTheme(page, theme === "light");
      await page.getByRole("button", { name: "Open Daily review", exact: true }).click();
      const history = page.getByRole("region", { name: "Recent runs" });
      const decision = history.getByRole("button", { name: "Needs input, 1", exact: true });
      await expect(decision).toBeVisible();
      await expect(page.getByRole("button", { name: "Run now", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: /^(Run|Edit) Daily review$/ })).toHaveCount(0);
      await expect(history.locator('[data-run-status="running"]')).toContainText("Event");
      await expect(history.getByText("Automation run failed or was skipped.")).toHaveCount(0);
      await expect(history.getByRole("button", { name: /^Details: (Failed|Skipped)/ })).toHaveCount(
        2,
      );
      await history.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `temp/verification/workflow-desk/runs-${theme}-${width}.png`,
        animations: "disabled",
      });
      await decision.click();
      await expect(
        history.locator('[data-run-status="input"]').getByText("Needs input", { exact: true }),
      ).toBeVisible();
      await expect(history.locator("[data-run-status]")).toHaveCount(1);
      await decision.click();
      await expect(history.locator("[data-run-status]")).toHaveCount(7);
      await page.setViewportSize({ width: 390, height: 820 });
      await page.getByRole("button", { name: /Show automation list/ }).click();
      await expect(page.getByRole("button", { name: "Run Daily review" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Run now", exact: true })).toHaveCount(0);
    });
  }
}
const SHOTS = "temp/verification/ui-hardening/simplify/automations";

type Calls = { command: string; args: Record<string, unknown> }[];
const fixtureCalls = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { automationFixtureCalls: Calls }).automationFixtureCalls,
  );
const setTheme = (page: Page, light: boolean) =>
  page.evaluate(
    (enabled) => document.documentElement.classList.toggle("theme-light", enabled),
    light,
  );
const fitsWidth = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

for (const { theme, width } of themeByWidth([390, 800, 1280])) {
  test(`work automations show project scheduling at ${width}px in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${PAGE}?workScope`);
    await setTheme(page, theme === "light");

    const projectReview = page.getByRole("button", { name: "Open Project review" });
    const scan = page.getByRole("button", { name: "Open Review code health" });
    const briefing = page.getByRole("button", { name: "Open Daily briefing" });
    await expect(projectReview).toBeVisible();
    await expect(scan).toHaveAccessibleDescription(/Project scan/);
    await expect(scan.getByText(/Daily at /)).toBeVisible();
    await expect(scan).toHaveAccessibleDescription(/Daily at .*, Next: /);
    await expect(briefing.getByText("Pending", { exact: true })).toBeVisible();
    await expect(briefing).toHaveAccessibleDescription(/, Next: /);
    await expect(page.getByText("New automation", { exact: true })).toBeVisible();
    const scanTitle = scan.getByText("Review code health", { exact: true });
    expect(await scanTitle.evaluate((title) => title.scrollWidth <= title.clientWidth)).toBe(true);
    await expect.poll(() => fitsWidth(page)).toBe(true);
    await page.screenshot({
      path: `temp/verification/work-design/automations/${theme}-${width}.png`,
      animations: "disabled",
    });

    await page.getByRole("button", { name: "Filter automations" }).click();
    await page.getByRole("button", { name: /^Project:/ }).click();
    await page.getByRole("option", { name: "project", exact: true }).click();
    await expect(projectReview).toBeVisible();
    await expect(briefing).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Reset filters", exact: true }).click();
    await expect(briefing).toBeVisible();

    if (width === 390) {
      await projectReview.click();
      await expect(projectReview).toBeHidden();
      await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Project review" })).toBeVisible();
      await expect(page.getByText("Next run", { exact: true })).toBeVisible();
      await page.screenshot({
        path: `temp/verification/work-design/automations/${theme}-${width}-detail.png`,
        animations: "disabled",
      });
      await page.getByRole("button", { name: /Show automation list/ }).click();
      await expect(projectReview).toBeVisible();
    }
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`automation working copy is a chip with a Worktree choice in ${theme} at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${PAGE}?hostWork`);
    await setTheme(page, theme === "light");
    await page.getByRole("button", { name: "Open Project review", exact: true }).click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Edit repeat", exact: true });
    // The working copy is one chip in the target row; its popover holds the Worktree choice.
    const chip = dialog.getByRole("button", { name: /^Workspace / });
    await expect(chip).toBeVisible();
    await chip.click();
    await page.getByRole("button", { name: /^Execution mode:/ }).click();
    await page.getByRole("option", { name: "Separate worktree", exact: true }).click();
    await expect(
      dialog.getByRole("button", { name: /^Workspace Separate worktree/ }),
    ).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/working-copy-${theme}-${width}.png` });
    expect(await fitsWidth(page)).toBe(true);
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`automation redesigned surfaces and proposal ${width} ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mkdir(SHOTS, { recursive: true });
    const capture = async (surface: string) => {
      await expect.poll(() => fitsWidth(page)).toBe(true);
      await page.screenshot({
        path: `${SHOTS}/${surface}-${theme}-${width}.png`,
        animations: "disabled",
      });
    };
    const visit = async (search = "") => {
      await page.goto(`${PAGE}${search}`);
      await setTheme(page, theme === "light");
    };
    await visit("?many");
    await expect(page.getByRole("button", { name: "Open Extra review 1" })).toBeVisible();
    await capture("list");
    await visit("?empty");
    await expect(page.getByRole("button", { name: "New automation", exact: true })).toBeVisible();
    await capture("empty-first-use");
    await page.getByRole("button", { name: "New automation", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Automation name" })).toBeVisible();
    await capture("editor-new");
    await page
      .locator("summary")
      .filter({ hasText: /^More options/ })
      .click();
    await page.getByRole("button", { name: /^Runs per day:/ }).scrollIntoViewIfNeeded();
    await capture("editor-more-options");
    await page.getByRole("button", { name: /^Add trigger/ }).click();
    await expect(page.getByRole("combobox", { name: "Search triggers" })).toBeVisible();
    await capture("trigger-list");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^Template/ }).click();
    await expect(page.getByRole("combobox", { name: "Search templates" })).toBeVisible();
    await capture("template-menu");
    await page.keyboard.press("Escape");
    await visit("?runs=mixed");
    await page.getByRole("button", { name: "Open Daily review", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Recent runs" })).toBeVisible();
    await page.getByRole("heading", { name: "Recent runs" }).scrollIntoViewIfNeeded();
    await capture("saved-recent-runs");
    await page.getByRole("button", { name: "AI assistant", exact: true }).click();
    await capture("assistant");
    await page.keyboard.press("Escape");
    await page.goto(`${PAGE}?hostWork&proposal`);
    await setTheme(page, theme === "light");
    const proposal = page.getByRole("dialog", {
      name: "Automation",
      exact: true,
    });
    // The proposal is a read-only confirmation: its instructions are a definition, not a field.
    await expect(
      proposal
        .getByRole("definition")
        .filter({ hasText: "Review fixture activity and report findings" }),
    ).toBeVisible();
    await capture("proposal");
    await proposal.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(proposal).toBeHidden();
    const calls = await fixtureCalls(page);
    expect(calls.some(({ args }) => args.method === "automations.save")).toBe(false);
  });
}

const savedAutomation = async (page: Page) =>
  (await fixtureCalls(page))
    .filter(({ args }) => args.method === "automations.save")
    .map(({ args }) => ({
      machine: args.machineId,
      automation: (args.params as { automation: Record<string, unknown> }).automation,
    }))
    .at(-1);

for (const theme of ["light", "dark"])
  test(`a new automation saves its template's event and its worktree in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${PAGE}?empty`);
    await setTheme(page, theme === "light");
    await page.getByRole("button", { name: "New automation", exact: true }).click();
    await page.getByRole("button", { name: /^Template/ }).click();
    const search = page.getByRole("combobox", { name: "Search templates", exact: true });
    // No Host reports Linear issues, so their template is not offered.
    await search.fill("linear");
    await expect(page.getByRole("option", { name: /linear/i })).toHaveCount(0);
    await search.fill("pull request");
    await page.getByRole("option", { name: /^Review pull requests/i }).click();
    await expect(page.getByText("Pull request opened", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /^Workspace Automatic workspace/ }).click();
    await page.getByRole("button", { name: /^Worktree:/ }).click();
    await page.getByRole("option", { name: "Fresh worktree", exact: true }).click();
    await expect(page.getByRole("button", { name: /^Workspace Fresh worktree/ })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/new-event-workspace-${theme}-1280.png` });
    await page.keyboard.press("Escape");
    expect(await fitsWidth(page)).toBe(true);
    await page.screenshot({ path: `${SHOTS}/new-event-${theme}-1280.png` });
    const more = page.locator("summary").filter({ hasText: /^More options/ });
    await more.click();
    await expect(
      page.getByRole("button", { name: /^Runs per day:.*Up to 20 a day/ }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect
      .poll(async () => (await savedAutomation(page))?.automation)
      .toMatchObject({
        projectId: "fixture-project",
        trigger: { kind: "event", event: "github.pull_request_opened" },
        isolate: true,
      });
  });

test("a connected computer's project chooses its workspace and only its own events", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto(`${PAGE}?empty&connected`);
  await page.getByRole("button", { name: "New automation", exact: true }).click();
  await page.getByRole("button", { name: /^Computer/ }).click();
  await page.getByRole("option", { name: "Workshop PC" }).click();
  await page.getByRole("button", { name: /^Template/ }).click();
  const search = page.getByRole("combobox", { name: "Search templates", exact: true });
  // Its Host is older: it reports blocked tasks, but not pull requests or messages.
  await search.fill("incoming");
  await expect(page.getByRole("option", { name: /^Triage incoming messages/ })).toHaveCount(0);
  await search.fill("blocked");
  await page.getByRole("option", { name: /^Explain blocked tasks/ }).click();
  await page.getByRole("button", { name: /^Workspace Automatic workspace/ }).click();
  await page.getByRole("button", { name: /^Worktree:/ }).click();
  await page.getByRole("option", { name: "Current", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect
    .poll(async () => await savedAutomation(page))
    .toMatchObject({
      machine: "fixture-connected",
      automation: {
        projectId: "connected-project",
        trigger: { kind: "event", event: "task.blocked" },
        isolate: false,
      },
    });
});

test("a General automation offers neither steps nor a workspace", async ({ page }) => {
  await page.goto(`${PAGE}?empty`);
  await page.getByRole("button", { name: "New automation", exact: true }).click();
  const steps = page.getByRole("radio", { name: "Steps", exact: true });
  await expect(steps).toBeVisible();
  await page.getByRole("button", { name: /^Project/ }).click();
  await page.getByRole("option", { name: "General", exact: true }).click();
  await expect(steps).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Workspace / })).toHaveCount(0);
});

for (const width of [1280, 800]) {
  test(`offline automation Host shows unavailable panel and partial outage preserves creation and drafts through recovery at ${width}px`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    // When all machines are unreachable, show the shared connection panel rather than an empty state.
    await page.goto(`${PAGE}?host=offline`);
    await expect(page.locator('[data-work-connection-notice="panel"]')).toBeVisible();
    await expect(page.getByRole("heading", { name: "Can’t reach tailm" })).toBeVisible();
    await expect(page.getByRole("button", { name: "New automation", exact: true })).toHaveCount(0);

    // Partial outage (local PC empty + tailm offline): creation works here and says nothing about tailm.
    await page.goto(`${PAGE}?host=partial`);
    const warning = page.locator('[data-work-connection-notice="inline"]');
    await expect(warning).toBeVisible();
    await expect(warning).toContainText(/tailm/);
    await expect(page.getByText("Automations unavailable", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Create your first automation", { exact: true })).toHaveCount(0);
    const blank = page.getByRole("button", {
      name: "New automation",
      exact: true,
    });
    await expect(blank).toBeVisible();
    await mkdir(SHOTS, { recursive: true });
    const capture = async (state: string) => {
      for (const light of [false, true]) {
        await setTheme(page, light);
        await page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
        });
        expect(await fitsWidth(page)).toBe(true);
        await page.screenshot({
          animations: "disabled",
          path: `${SHOTS}/offline-${state}-${light ? "light" : "dark"}-${width}.png`,
        });
      }
    };
    await capture("empty");
    await warning.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(warning).toBeVisible();
    await blank.click();
    const dialog = page.getByRole("dialog", { name: "New automation", exact: true });
    const name = dialog.getByRole("textbox", {
      name: "Automation name",
      exact: true,
    });
    const instructions = dialog.getByRole("combobox", {
      name: "Instructions",
      exact: true,
    });
    await name.fill("Preserve offline draft");
    await instructions.fill("Owner instructions survive connection recovery.");
    await expect(dialog.locator("[data-work-connection-notice]")).toHaveCount(0);
    // The away machine is still offered by name, so its state is found where it would be chosen.
    await dialog.getByRole("button", { name: /^Computer:/ }).click();
    await expect(page.getByRole("option", { name: /tailm/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await page.keyboard.press("Escape");
    await capture("draft");
    await page.evaluate(() => {
      (
        window as unknown as {
          automationFixtureControl: { remoteAvailable: boolean };
        }
      ).automationFixtureControl.remoteAvailable = true;
    });
    await expect(name).toHaveValue("Preserve offline draft");
    await expect(instructions).toHaveValue("Owner instructions survive connection recovery.");
    await capture("recovered");
    const calls = await fixtureCalls(page);
    expect(
      calls.filter(
        ({ command, args }) =>
          command === "remote_request" &&
          args.method === "environment.describe" &&
          args.fresh === true,
      ).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      calls.some(
        ({ command, args }) =>
          command === "remote_request" &&
          ["automations.save", "automations.runNow"].includes(String(args.method)),
      ),
    ).toBe(false);
    expect(errors).toEqual([]);
  });
}

test("automation save keeps its label and focus while fields lock and failures preserve the draft", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(PAGE);
  await page.getByRole("button", { name: "Open Daily review", exact: true }).click();
  const name = page.getByRole("textbox", {
    name: "Automation name",
    exact: true,
  });
  await name.fill("Keep this edited automation");
  await page.evaluate(() => {
    (
      window as unknown as { automationFixtureControl: { holdSave: boolean } }
    ).automationFixtureControl.holdSave = true;
  });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect(save).toHaveAttribute("aria-busy", "true");
  await expect(save).toBeFocused();
  await expect(save).toHaveText("Save");
  await expect(name).toBeDisabled();
  expect(await save.evaluate((node) => node.closest("[inert]") === null)).toBe(true);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  expect(
    (await fixtureCalls(page)).filter(({ args }) => args.method === "automations.save").length,
  ).toBe(1);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 390) {
      await expect
        .poll(() =>
          page
            .getByRole("combobox", {
              name: "Instructions",
              exact: true,
              includeHidden: true,
            })
            .evaluate((node) => node.getBoundingClientRect().height),
        )
        .toBeLessThan(220);
      expect((await name.boundingBox())!.width).toBeGreaterThan(300);
    }
    for (const light of [false, true]) {
      await page.evaluate(
        (value) => document.documentElement.classList.toggle("theme-light", value),
        light,
      );
      await expect(save).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `temp/verification/2026-10-25-full-ui/automation-save-${width}-${light ? "light" : "dark"}.png`,
      });
    }
  }
  await page.evaluate(() => {
    const control = (
      window as unknown as {
        automationFixtureControl: {
          holdSave: boolean;
          finishSave: (error?: string) => void;
        };
      }
    ).automationFixtureControl;
    control.holdSave = false;
    control.finishSave("Save unavailable; retry your changes");
  });
  await expect(save).not.toHaveAttribute("aria-busy", "true");
  await expect(name).toBeEnabled();
  await expect(name).toHaveValue("Keep this edited automation");
  const failure = page.getByRole("alert").filter({ hasText: "Could not save the automation." });
  await expect(failure).toBeVisible();
  await expect(failure).toContainText("Save unavailable; retry your changes");
  await save.click();
  await expect(failure).toBeHidden();
  await expect(name).toHaveValue("Keep this edited automation");
});

for (const width of [390, 1440]) {
  test(`automation drafts, filters, discard and delete confirmations at ${width}px`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    // Nine automations are past the filter threshold, so the filter is offered.
    await page.goto(`${PAGE}?many`);
    const showList = page.getByRole("button", {
      name: /^Show automation list/,
    });
    const details = page.getByRole("button", { name: "Details", exact: true });
    await page.getByRole("button", { name: "Open Daily review", exact: true }).click();
    const name = page.getByRole("textbox", {
      name: "Automation name",
      exact: true,
      includeHidden: true,
    });
    await name.fill("Edited fixture review");
    if (width === 390) await showList.click();
    const filters = page.getByRole("button", {
      name: "Filter automations",
      exact: true,
    });
    await filters.click();
    const filter = page.getByRole("searchbox", {
      name: "Filter automations",
      exact: true,
    });
    await filter.fill("no matching fixture");
    await expect(name).toHaveValue("Edited fixture review");
    // The filter trigger owns the one reset.
    await expect(page.getByText("No matching automations", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Reset filters", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Open Extra review 1", exact: true }),
    ).toBeVisible();
    await expect(filter).toBeHidden();
    if (width === 390) await details.click();
    await expect(name).toHaveValue("Edited fixture review");
    // A new automation never drops the open draft silently.
    await page.getByRole("button", { name: "New automation", exact: true }).click();
    const discard = page.getByRole("dialog", {
      name: "Discard changes",
      exact: true,
    });
    await expect(discard).toBeVisible();
    await discard.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(discard).toBeHidden();
    await expect(name).toBeVisible();
    await expect(name).toHaveValue("Edited fixture review");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    if (width === 390) await showList.click();
    const savedReview = page.getByRole("button", {
      name: "Open Edited fixture review",
      exact: true,
    });
    await expect(savedReview).toBeVisible();
    if (width === 390) await savedReview.click();
    // Delete is one direct button; its confirmation can be cancelled.
    await expect(page.getByRole("button", { name: "Automation actions" })).toHaveCount(0);
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    const confirmation = page.getByRole("dialog", {
      name: "Delete automation",
      exact: true,
    });
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(confirmation).toBeHidden();
    expect(
      (await fixtureCalls(page)).filter(({ args }) => args.method === "automations.delete").length,
    ).toBe(0);
    for (const light of [false, true]) {
      await setTheme(page, light);
      expect(await fitsWidth(page)).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`automations-${light ? "light" : "dark"}.png`),
      });
    }
    expect(errors).toEqual([]);
  });
}

test("automation templates, trigger list and scoped AI", async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.experimental.social.v1", "true"));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(`${PAGE}?empty`);
  await page.getByRole("button", { name: "New automation", exact: true }).click();
  const name = page.getByRole("textbox", {
    name: "Automation name",
    exact: true,
  });
  await expect(name).toHaveValue("");
  await page.getByRole("button", { name: /^Template/ }).click();
  await page.getByRole("combobox", { name: "Search templates", exact: true }).fill("incoming");
  await expect(page.getByRole("option", { name: /^Triage incoming messages/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /^Generate docs/ })).toHaveCount(0);
  await page.getByRole("option", { name: /^Triage incoming messages/ }).click();
  await expect(name).toHaveValue("Triage incoming messages");
  // The template's event came along; removing it frees the one trigger.
  await expect(page.getByText("Message received", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove trigger", exact: true }).click();
  await page.getByRole("button", { name: /^Add trigger/ }).click();
  await page.getByRole("combobox", { name: "Search triggers", exact: true }).fill("tasks");
  const option = page.getByRole("option", { name: /^Task blocked/ });
  await expect(option).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("automation-trigger-picker.png"),
  });
  await expect
    .poll(async () => (await option.boundingBox())?.height ?? 0)
    .toBeGreaterThanOrEqual(36);
  await page.keyboard.press("Enter");
  // The Host runs one schedule or one of its own events.
  await expect(page.getByText("Task created", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "AI assistant", exact: true }).click();
  await page
    .getByRole("textbox", { name: "AI assistant", exact: true })
    .fill("Explain the failed runs");
  await page.getByRole("button", { name: "Open assistant", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { assistantLaunch?: { cwd: string } }).assistantLaunch?.cwd,
      ),
    )
    .toBe("C:/fixture/project");
  // The assistant is an on-demand dialog: it closes after launching and keeps the open draft.
  await expect(page.getByRole("dialog", { name: "AI assistant", exact: true })).toBeHidden();
  await expect(name).toHaveValue("Triage incoming messages");
  await page.getByRole("button", { name: "AI assistant", exact: true }).click();
  const generalScope = page.getByRole("radio", {
    name: "General",
    exact: true,
  });
  await generalScope.focus();
  await generalScope.press("Space");
  await expect(generalScope).toBeChecked();
  await page
    .getByRole("textbox", { name: "AI assistant", exact: true })
    .fill("Plan a general automation");
  await page.getByRole("button", { name: "Open assistant", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { assistantLaunch?: { cwd: string } }).assistantLaunch?.cwd,
      ),
    )
    .toBe("C:/fixture/home");
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 960 });
    for (const light of [false, true]) {
      await setTheme(page, light);
      expect(await fitsWidth(page)).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`automation-workspace-${width}-${light ? "light" : "dark"}.png`),
      });
    }
  }
});

test("a background draft holds exactly one time trigger or Host event", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${PAGE}?hostWork`);
  await page.getByRole("button", { name: "New automation", exact: true }).click();
  await page.getByRole("textbox", { name: "Automation name" }).fill("Continuous review");
  await page.getByRole("combobox", { name: "Instructions", exact: true }).fill("Review.");
  const add = page.getByRole("button", { name: /^Add trigger/ });
  const create = page.getByRole("button", { name: "Create", exact: true });
  // Without a trigger the draft is unsavable, and the reason is visible.
  await expect(create).toBeDisabled();
  await expect(page.getByText("Choose one schedule or event to continue.")).toBeVisible();
  await add.click();
  await page.getByRole("option", { name: /^Continuous/ }).click();
  await expect(add).toHaveCount(0);
  await expect(create).toBeEnabled();
  await page.getByRole("button", { name: "Remove trigger", exact: true }).click();
  await expect(add).toBeVisible();
});

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`automation visual caller states ${width} ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${PAGE}?host=partial`);
    await setTheme(page, theme === "light");
    await expect(page.locator('[data-work-connection-notice="inline"]')).toBeVisible();
    await mkdir("temp/verification/automations-devices-visual", {
      recursive: true,
    });
    await page.screenshot({
      path: `temp/verification/automations-devices-visual/${theme}-${width}-automations-offline.png`,
      animations: "disabled",
    });
    await page.getByRole("button", { name: "New automation", exact: true }).click();
    await page.getByRole("button", { name: "AI assistant", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "AI assistant", exact: true })).toBeVisible();
    await page.screenshot({
      path: `temp/verification/automations-devices-visual/${theme}-${width}-automation-assistant.png`,
      animations: "disabled",
    });
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`automation recent runs feedback visual ${width} ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const state of ["slow", "error"]) {
      await page.goto(`${PAGE}?runs=${state}`);
      await setTheme(page, theme === "light");
      await page.getByRole("button", { name: "Open Daily review", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Recent runs" })).toBeVisible();
      const message =
        state === "slow"
          ? page.getByRole("status", { name: "Loading…" })
          : page.getByRole("alert").filter({ hasText: "Could not load recent runs." });
      await expect(message).toBeVisible();
      await page.screenshot({
        path: `temp/verification/automations-devices-visual/${theme}-${width}-history-${state}.png`,
        animations: "disabled",
      });
      if (state === "error") {
        // The Host's reason sits behind the failure's Details control.
        await message.getByRole("button", { name: /^Details/ }).click();
        await expect(page.getByText("Fixture: run history is unavailable right now")).toBeVisible();
      }
    }
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  const light = theme === "light";
  test(`trigger row density ${light ? "light" : "dark"} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${PAGE}?triggerDensity`);
    await page.evaluate(
      (theme) => document.documentElement.classList.toggle("theme-light", theme),
      light,
    );
    const row = page.locator('[data-control-min-height="large"]');
    await expect(row).toBeVisible();
    const heights: number[] = [];
    for (const density of ["compact", "comfortable", "touch"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.controlDensity = value;
      }, density);
      const measured = await row.evaluate((node) => ({
        height: node.getBoundingClientRect().height,
        minimum: parseFloat(getComputedStyle(node).minBlockSize),
        scroll: node.scrollHeight,
        client: node.clientHeight,
      }));
      expect(measured.height).toBeGreaterThanOrEqual(measured.minimum);
      expect(measured.scroll).toBeLessThanOrEqual(measured.client + 1);
      heights.push(measured.height);
    }
    expect(heights[0]).toBeGreaterThanOrEqual(40);
    expect(heights[1]).toBeGreaterThanOrEqual(heights[0]!);
    expect(heights[2]).toBeGreaterThanOrEqual(heights[1]!);
    await page.screenshot({
      path: `temp/verification/feature-controls/trigger-${light ? "light" : "dark"}-${width}.png`,
    });
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`automation surface geometry ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mkdir("temp/verification/automation-terminal", { recursive: true });
    await page.goto(PAGE);
    await setTheme(page, theme === "light");
    const card = page.getByRole("button", {
      name: "Open Daily review",
      exact: true,
    });
    await expect(card).toBeVisible();
    // The enable switch follows the row button and stays outside its hit area.
    const toggle = page.getByRole("switch", { name: "Pause Daily review" });
    await expect(toggle).toBeVisible();
    const toggleBox = (await toggle.boundingBox())!;
    const cardBox = (await card.boundingBox())!;
    expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(toggleBox.x + 0.5);
    const list = page.locator(".automation-list");
    await expect(list).toHaveCSS("border-inline-end-width", "1px");
    await page.screenshot({
      path: `temp/verification/automation-terminal/automation-${theme}-${width}-single.png`,
    });
    // First use: one New automation action that does not move or resize on hover.
    await page.goto(`${PAGE}?empty`);
    await setTheme(page, theme === "light");
    const start = page.getByRole("button", {
      name: "New automation",
      exact: true,
    });
    await expect(start).toBeVisible();
    const before = await start.boundingBox();
    await start.hover();
    expect(await start.boundingBox()).toEqual(before);
    await page.screenshot({
      path: `temp/verification/automation-terminal/automation-${theme}-${width}-start-hover.png`,
    });
    await page.goto(PAGE);
    await setTheme(page, theme === "light");
    await page.setViewportSize({ width: 600, height: 900 });
    await expect(page.locator(".automation-list")).toBeVisible();
    await expect(page.locator(".automation-list")).toHaveCSS("border-inline-end-width", "0px");
    await expect(page.locator(".automation-list")).toHaveCSS("border-block-end-width", "0px");
  });
}
