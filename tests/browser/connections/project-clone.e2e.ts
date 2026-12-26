import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { settleLayout, type Theme } from "../support/uiLayoutAssertions";

const FIXTURE = "/tests/browser/connections/project-clone.html";
const EVIDENCE = "temp/verification/2026-12-26-run-anywhere";
const MB = 1024 ** 2;

const RUNNING_STATUS_38 = "Receiving objects · 38% · 81 MB · 13 MB/s";
const RUNNING_STATUS_72 = "Receiving objects · 72% · 154 MB · 16 MB/s";
const HELD_NOTICE = "Wait for the project to open on the selected computer or cancel the move.";
const ACCESS_FAILURE =
  "The selected computer cannot sign in to the repository. Switch between SSH and HTTPS or sign in there.";

type FixtureHandle = {
  setStatus: (status: Record<string, unknown>) => void;
  getEvents: () => {
    startedOps: Array<{
      machineId: string;
      operationId: string;
      url: string;
      parentPath: string;
      name?: string;
      path: string;
    }>;
    cancelledOps: string[];
    openedPaths: string[];
    submittedMessages: string[];
    addMachineRequested: number;
    currentCwd: string;
  };
  setTheme: (theme: Theme) => void;
  setPaneWidth: (width: number | null) => void;
};

async function fixtureEvents(page: Page) {
  return page.evaluate(() =>
    (
      window as unknown as { __projectCloneFixture: FixtureHandle }
    ).__projectCloneFixture.getEvents(),
  );
}

async function setCloneStatus(page: Page, status: Record<string, unknown>) {
  await page.evaluate(
    (next) =>
      (
        window as unknown as { __projectCloneFixture: FixtureHandle }
      ).__projectCloneFixture.setStatus(next),
    status,
  );
}

async function setVisualState(
  page: Page,
  theme: Theme,
  width: number,
  paneWidth: number | null = null,
) {
  await page.setViewportSize({ width, height: 820 });
  await page.evaluate(
    ({ nextTheme, nextPaneWidth }) => {
      const api = (window as unknown as { __projectCloneFixture: FixtureHandle })
        .__projectCloneFixture;
      api.setTheme(nextTheme);
      api.setPaneWidth(nextPaneWidth);
    },
    { nextTheme: theme, nextPaneWidth: paneWidth },
  );
  await settleLayout(page);
}

function machineChip(page: Page): Locator {
  return page.locator('[data-composer-chip="machine"]');
}

function composerTextbox(page: Page): Locator {
  return page.locator("textarea").first();
}

function sendButton(page: Page): Locator {
  return page.getByRole("button", { name: /^Send\b/ }).first();
}

async function openAddDialogForVps(page: Page) {
  await machineChip(page).click();
  const menu = page.getByRole("menu", { name: "Run on" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitemradio", { name: "Add to my-vps" }).click();
  const dialog = page.getByRole("dialog", { name: "Add to my-vps" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Clone", exact: true })).toBeEnabled();
  return dialog;
}

test("Run on picker lists Add computer… last and dispatches the add-machine flow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(FIXTURE);

  await expect(machineChip(page)).toContainText("This computer");
  await expect(page.getByText("Could not load background work.")).toHaveCount(0);
  await machineChip(page).click();

  const menu = page.getByRole("menu", { name: "Run on" });
  await expect(menu).toBeVisible();

  const items = menu.locator('[role="menuitem"], [role="menuitemradio"]');
  const labels = (await items.allInnerTexts()).map((text) => text.trim());
  expect(labels[0]).toBe("This computer");
  expect(labels).toContain("Add to my-vps");
  expect(labels[labels.length - 1]).toBe("Add computer…");
  await expect(menu.getByRole("menuitemradio", { name: "This computer" })).toHaveAttribute(
    "aria-checked",
    "true",
  );

  await menu.getByRole("menuitem", { name: "Add computer…" }).click();
  await expect(menu).toHaveCount(0);
  expect((await fixtureEvents(page)).addMachineRequested).toBe(1);
});

test("cloning keeps typing usable, holds Send quietly, stays on one line at 1280px, fits 360px, and Cancel releases Send", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(FIXTURE);

  const dialog = await openAddDialogForVps(page);
  await expect(dialog.getByRole("textbox", { name: "Folder on my-vps" })).toHaveValue("/home/dev");
  await expect(dialog.getByRole("checkbox", { name: ".env.local" })).toBeChecked();

  await dialog.getByRole("button", { name: "Clone", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const pane = page.locator("[data-pane-shell]");
  const progress = pane.getByRole("progressbar", { name: "Cloning bycoda on my-vps" });
  const titleEl = pane.getByText("Cloning bycoda on my-vps", { exact: true });
  const statusEl = pane.getByText(RUNNING_STATUS_38, { exact: true });
  await expect(progress).toBeVisible();
  await expect(titleEl).toBeVisible();
  await expect(statusEl).toBeVisible();
  await expect(page.getByText("Could not load background work.")).toHaveCount(0);
  // The yellow send-held notice stays hidden while the clone row itself is visible.
  await expect(page.getByText(HELD_NOTICE)).toHaveCount(0);

  // At 1280 px the title and the single status string share one line.
  await settleLayout(page);
  const titleBox = await titleEl.boundingBox();
  const statusBox = await statusEl.boundingBox();
  expect(titleBox).not.toBeNull();
  expect(statusBox).not.toBeNull();
  const titleMidY = titleBox!.y + titleBox!.height / 2;
  const statusMidY = statusBox!.y + statusBox!.height / 2;
  expect(Math.abs(titleMidY - statusMidY)).toBeLessThanOrEqual(6);
  expect(statusBox!.x).toBeGreaterThanOrEqual(titleBox!.x + titleBox!.width - 1);

  const started = (await fixtureEvents(page)).startedOps;
  expect(started).toHaveLength(1);
  expect(started[0]).toMatchObject({
    machineId: "fixture-vps",
    url: "git@github.com:bycoda/bycoda.git",
    parentPath: "/home/dev",
    name: "bycoda",
  });

  // Typing still works while the clone runs, and Send stays held without showing the yellow banner.
  const input = composerTextbox(page);
  await input.click();
  await input.fill("Check the deployment scripts on my-vps");
  await expect(input).toHaveValue("Check the deployment scripts on my-vps");
  await expect(sendButton(page)).toBeDisabled();
  await expect(page.getByText(HELD_NOTICE)).toHaveCount(0);
  await input.press("Enter");
  expect((await fixtureEvents(page)).submittedMessages).toEqual([]);

  // Measure layout before and after a progress update: neither composer nor workspace bar moves.
  const workspaceBar = page.locator("[data-composer-workspace]");
  await settleLayout(page);
  const inputBefore = await input.boundingBox();
  const barBefore = await workspaceBar.boundingBox();
  expect(inputBefore).not.toBeNull();
  expect(barBefore).not.toBeNull();

  await setCloneStatus(page, {
    state: "running",
    phase: "Receiving objects",
    percent: 72,
    receivedBytes: 154 * MB,
    bytesPerSecond: 16 * MB,
    error: null,
  });
  await expect(pane.getByText(RUNNING_STATUS_72, { exact: true })).toBeVisible();
  await settleLayout(page);
  const inputAfter = await input.boundingBox();
  const barAfter = await workspaceBar.boundingBox();
  expect(Math.abs(inputAfter!.y - inputBefore!.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(inputAfter!.height - inputBefore!.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(barAfter!.y - barBefore!.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(barAfter!.height - barBefore!.height)).toBeLessThanOrEqual(1);

  // At a 360 px pane nothing overflows horizontally.
  await setVisualState(page, "dark", 800, 360);
  const paneOverflow = await pane.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(paneOverflow.scrollWidth).toBeLessThanOrEqual(paneOverflow.clientWidth + 1);
  await setVisualState(page, "dark", 1280, null);

  // Cancel calls projects.clone.cancel, removes the row, keeps the draft, and releases Send.
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(progress).toHaveCount(0);
  await expect(pane.getByText("Cloning bycoda on my-vps", { exact: true })).toHaveCount(0);
  expect((await fixtureEvents(page)).cancelledOps).toEqual([started[0].operationId]);
  await expect(input).toHaveValue("Check the deployment scripts on my-vps");
  await expect(sendButton(page)).toBeEnabled();
  await sendButton(page).click();
  await expect
    .poll(async () => (await fixtureEvents(page)).submittedMessages)
    .toEqual(["Check the deployment scripts on my-vps"]);
});

test("a failed clone shows plain access recovery with Retry and Dismiss, and Retry or done moves the draft", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${FIXTURE}?cloneState=failed`);

  const dialog = await openAddDialogForVps(page);
  await dialog.getByRole("button", { name: "Clone", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await expect(page.getByText(ACCESS_FAILURE, { exact: true })).toBeVisible();
  await expect(page.getByText("Permission denied (publickey)")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Dismiss", exact: true })).toBeVisible();
  await expect(page.getByText(HELD_NOTICE)).toHaveCount(0);

  // Technical error stays behind Details.
  await page.getByRole("button", { name: "Details: bycoda on my-vps", exact: true }).click();
  await expect(page.getByText(/Permission denied \(publickey\)/)).toBeVisible();
  await page.keyboard.press("Escape");

  // Draft stays editable while failed, and Send stays held until dismissed or completed.
  const input = composerTextbox(page);
  await input.fill("Finish moving this draft to my-vps");
  await expect(sendButton(page)).toBeDisabled();

  // Dismiss removes the failed row and releases Send without losing the draft.
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(page.getByText(ACCESS_FAILURE, { exact: true })).toHaveCount(0);
  await expect(input).toHaveValue("Finish moving this draft to my-vps");
  await expect(sendButton(page)).toBeEnabled();

  // Start again, fail once, then Retry and complete: the draft moves to my-vps automatically.
  const retryDialog = await openAddDialogForVps(page);
  await retryDialog.getByRole("button", { name: "Clone", exact: true }).click();
  await expect(page.getByText(ACCESS_FAILURE, { exact: true })).toBeVisible();

  const beforeRetry = (await fixtureEvents(page)).startedOps.length;
  await setCloneStatus(page, {
    state: "running",
    phase: "Receiving objects",
    percent: 38,
    receivedBytes: 81 * MB,
    bytesPerSecond: 13 * MB,
    error: null,
  });
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText(RUNNING_STATUS_38, { exact: true })).toBeVisible();
  const afterRetry = (await fixtureEvents(page)).startedOps;
  expect(afterRetry.length).toBe(beforeRetry + 1);
  expect(afterRetry.at(-1)!.operationId).not.toBe(afterRetry.at(-2)!.operationId);

  await setCloneStatus(page, {
    state: "done",
    phase: "Updating files",
    percent: 100,
    receivedBytes: 210 * MB,
    bytesPerSecond: 18 * MB,
    path: "/home/dev/bycoda",
    error: null,
  });

  await expect(
    page.locator("[data-pane-shell]").getByText("Cloning bycoda on my-vps", { exact: true }),
  ).toHaveCount(0);
  await expect(page.locator("[data-project-clone-fixture]")).toHaveAttribute(
    "data-session-cwd",
    "remote://env-my-vps/home/dev/bycoda",
  );
  await expect(machineChip(page)).toContainText("my-vps");
  await expect(input).toHaveValue("Finish moving this draft to my-vps");
  await expect(sendButton(page)).toBeEnabled();
});

test("Clone Git repository offers Computer choice with This computer first and updates folder", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(`${FIXTURE}?view=clone-repo`);

  const dialog = page.getByRole("dialog", { name: "Clone Git repository" });
  await expect(dialog).toBeVisible();
  const computer = dialog.getByRole("button", { name: /^Computer:/ });
  await expect(computer).toContainText("This computer");
  const folder = dialog.getByRole("textbox", { name: "Destination folder" });
  await expect(folder).toHaveValue("/Users/dev");

  await computer.click();
  const options = page.getByRole("option");
  const labels = (await options.allInnerTexts()).map((text) => text.trim());
  expect(labels[0]).toBe("This computer");
  expect(labels).toContain("my-vps");

  await page.getByRole("option", { name: "my-vps", exact: true }).click();
  await expect(computer).toContainText("my-vps");
  await expect(folder).toHaveValue("/home/dev");
});

test("ProjectCloneRail fits a 240px rail while running and when failed", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 320 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${FIXTURE}?view=rail`);

  const rail = page.locator("[data-project-rail]");
  await expect(rail.getByText("bycoda on my-vps", { exact: true })).toBeVisible();
  await expect(rail.getByText(RUNNING_STATUS_38, { exact: true })).toBeVisible();
  await settleLayout(page);
  const railBox = await rail.boundingBox();
  expect(railBox?.width).toBeCloseTo(240, 0);
  const runningOverflow = await rail.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(runningOverflow.scrollWidth).toBeLessThanOrEqual(runningOverflow.clientWidth + 1);

  await setCloneStatus(page, {
    state: "failed",
    phase: "Starting",
    percent: null,
    receivedBytes: null,
    bytesPerSecond: null,
    error: {
      code: "access",
      message:
        "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.",
    },
  });
  await expect(rail.getByText(ACCESS_FAILURE, { exact: true })).toBeVisible();
  await settleLayout(page);
  const failedOverflow = await rail.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(failedOverflow.scrollWidth).toBeLessThanOrEqual(failedOverflow.clientWidth + 1);
});

// Full light/dark x 1280/800 + 360px pane + 240px rail capture set for visual audit.
test("captures real fixture screenshots across themes and widths", async ({ page }) => {
  mkdirSync(EVIDENCE, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });

  const matrix: Array<{ theme: Theme; width: number }> = [
    { theme: "light", width: 1280 },
    { theme: "dark", width: 1280 },
    { theme: "light", width: 800 },
    { theme: "dark", width: 800 },
  ];

  // 1. Open picker, Add dialog, and running clone row (plus 360px pane).
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(FIXTURE);
  await expect(page.getByText("Could not load background work.")).toHaveCount(0);
  await composerTextbox(page).fill("Check the deployment scripts on my-vps");

  for (const { theme, width } of matrix) {
    await setVisualState(page, theme, width);
    await machineChip(page).click();
    await expect(page.getByRole("menu", { name: "Run on" })).toBeVisible();
    await settleLayout(page);
    await page.screenshot({ path: `${EVIDENCE}/picker-open-${theme}-${width}.png` });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu", { name: "Run on" })).toHaveCount(0);
  }

  const addDialog = await openAddDialogForVps(page);
  for (const { theme, width } of matrix) {
    await setVisualState(page, theme, width);
    await page.screenshot({ path: `${EVIDENCE}/add-dialog-${theme}-${width}.png` });
  }

  await addDialog.getByRole("button", { name: "Clone", exact: true }).click();
  await expect(addDialog).toHaveCount(0);
  await expect(page.getByText(RUNNING_STATUS_38, { exact: true })).toBeVisible();

  for (const { theme, width } of matrix) {
    await setVisualState(page, theme, width);
    await page.screenshot({ path: `${EVIDENCE}/clone-running-${theme}-${width}.png` });
  }
  for (const theme of ["light", "dark"] as const) {
    await setVisualState(page, theme, 800, 360);
    await page.screenshot({ path: `${EVIDENCE}/clone-running-${theme}-360.png` });
  }

  // 2. Failed clone row (code: access) at 1280, 800, and 360px pane.
  await setCloneStatus(page, {
    state: "failed",
    phase: "Starting",
    percent: null,
    receivedBytes: null,
    bytesPerSecond: null,
    error: {
      code: "access",
      message:
        "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.",
    },
  });
  await expect(page.getByText(ACCESS_FAILURE, { exact: true })).toBeVisible();

  for (const { theme, width } of matrix) {
    await setVisualState(page, theme, width, null);
    await page.screenshot({ path: `${EVIDENCE}/clone-failed-${theme}-${width}.png` });
  }
  for (const theme of ["light", "dark"] as const) {
    await setVisualState(page, theme, 800, 360);
    await page.screenshot({ path: `${EVIDENCE}/clone-failed-${theme}-360.png` });
  }

  // 3. Clone Git repository dialog with the Computer choice.
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(`${FIXTURE}?view=clone-repo`);
  const cloneRepoDialog = page.getByRole("dialog", { name: "Clone Git repository" });
  await expect(cloneRepoDialog).toBeVisible();
  await cloneRepoDialog.getByRole("button", { name: /^Computer:/ }).click();
  await page.getByRole("option", { name: "my-vps", exact: true }).click();
  await expect(cloneRepoDialog.getByRole("textbox", { name: "Destination folder" })).toHaveValue(
    "/home/dev",
  );
  await cloneRepoDialog
    .getByRole("textbox", { name: "Repository URL" })
    .fill("https://github.com/bycoda/bycoda.git");

  for (const { theme, width } of matrix) {
    await setVisualState(page, theme, width);
    await page.screenshot({ path: `${EVIDENCE}/clone-repo-${theme}-${width}.png` });
  }

  // 4. ProjectCloneRail at 240px wide, running and failed, light and dark.
  await page.setViewportSize({ width: 320, height: 320 });
  await page.goto(`${FIXTURE}?view=rail`);
  const rail = page.locator("[data-project-rail]");
  await expect(rail.getByText(RUNNING_STATUS_38, { exact: true })).toBeVisible();
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate(
      (nextTheme) =>
        (
          window as unknown as { __projectCloneFixture: FixtureHandle }
        ).__projectCloneFixture.setTheme(nextTheme),
      theme,
    );
    await settleLayout(page);
    await rail.screenshot({ path: `${EVIDENCE}/clone-rail-running-${theme}.png` });
  }

  await setCloneStatus(page, {
    state: "failed",
    phase: "Starting",
    percent: null,
    receivedBytes: null,
    bytesPerSecond: null,
    error: {
      code: "access",
      message:
        "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.",
    },
  });
  await expect(rail.getByText(ACCESS_FAILURE, { exact: true })).toBeVisible();
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate(
      (nextTheme) =>
        (
          window as unknown as { __projectCloneFixture: FixtureHandle }
        ).__projectCloneFixture.setTheme(nextTheme),
      theme,
    );
    await settleLayout(page);
    await rail.screenshot({ path: `${EVIDENCE}/clone-rail-failed-${theme}.png` });
  }
});
