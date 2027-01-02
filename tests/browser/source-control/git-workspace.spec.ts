import { test, expect } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === "passed")
    await page.screenshot({ path: testInfo.outputPath("workspace.png") });
});

test("column filters combine and remain resettable with no matches", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await open(page);
  const graph = page.getByRole("region", { name: "Commit graph", exact: true });
  await graph.getByRole("button", { name: "Filter Author", exact: true }).click();
  const author = page.getByRole("dialog", { name: "Filter Author", exact: true });
  await author.getByRole("textbox", { name: "Author", exact: true }).fill("Deniz");
  await author.getByRole("textbox").press("Escape");
  await expect(graph.locator(".git-history-item")).toHaveCount(20);
  await graph.getByRole("button", { name: "Filter Commit Message", exact: true }).click();
  const message = page.getByRole("dialog", { name: "Filter Commit Message", exact: true });
  await message.getByRole("textbox").fill("no such commit");
  await expect(graph).toContainText("No matching commits");
  await message.getByRole("button", { name: "Reset", exact: true }).click();
  await message.getByRole("textbox").press("Escape");
  await expect(graph.locator(".git-history-item")).toHaveCount(40);
});

test("stash actions fit a narrow rail and commit files remain navigable", async ({
  page,
}, testInfo) => {
  await open(page);
  const dialog = page.getByRole("dialog", { name: "Commit graph", exact: true });
  const sash = dialog.getByRole("separator", { name: "Resize branches", exact: true });
  await sash.focus();
  await sash.press("Home");
  await dialog.getByRole("button", { name: /^Stashes/ }).click();
  const stash = dialog.getByRole("button", { name: "WIP: keyboard navigation", exact: true });
  await expect(stash).toBeVisible();
  expect(
    await stash.evaluate((element) => {
      const rail = element.closest("aside")!;
      return rail.scrollWidth <= rail.clientWidth;
    }),
  ).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("stash-narrow.png") });
  await dialog
    .getByRole("button", { name: "Actions for WIP: keyboard navigation", exact: true })
    .click();
  await expect(page.getByRole("menuitem", { name: /^Apply\b/ })).toBeVisible();
  await page.getByRole("menuitem", { name: /^Apply\b/ }).press("Escape");
  await dialog.getByRole("button").filter({ hasText: "Workspace change 39" }).click();
  const search = dialog.getByRole("searchbox", { name: "Filter commit files", exact: true });
  await search.fill("theme");
  await expect(
    dialog.getByRole("region", { name: "Changed files", exact: true }).getByRole("button"),
  ).toHaveCount(1);
  await search.fill("");
  const changed = dialog.getByRole("region", { name: "Changed files", exact: true });
  await changed.getByRole("button", { name: /^src\/theme\.css/ }).click();
  await expect(changed.getByRole("button", { name: /^src\/theme\.css/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(changed.getByRole("button", { name: /^src\/workspace\.tsx/ })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await page.screenshot({ path: testInfo.outputPath("commit-inspector.png") });
  await dialog
    .locator("summary")
    .filter({ hasText: /^Changed files$/ })
    .press("Enter");
  await expect(search).toBeHidden();
  await expect(dialog.getByRole("group", { name: "src/theme.css", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Close commit details", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "Working tree actions", exact: true }),
  ).toBeVisible();
});

test("keeps commit file selection on failed rename/create and fetch, with one error owner and working fetch retry", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    "/tests/browser/source-control/git-workspace.html?fail-branch-naming&fail-fetch",
    {
      waitUntil: "domcontentloaded",
    },
  );
  await page.getByRole("button", { name: "Graph", exact: true }).click();
  await page.getByRole("button", { name: "Open full graph", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Commit graph", exact: true });
  await expect(dialog).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Switch to feature/graph", exact: true }),
  ).toBeVisible({ timeout: 30000 });

  // Select a commit and a specific file in the commit inspector.
  await dialog.getByRole("button").filter({ hasText: "Workspace change 39" }).click();
  const changed = dialog.getByRole("region", { name: "Changed files", exact: true });
  await changed.getByRole("button", { name: /^src\/theme\.css/ }).click();
  await expect(changed.getByRole("button", { name: /^src\/theme\.css/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Trigger Rename branch on main and fail inline: only the modal owns the error, and selection stays intact.
  await dialog.getByRole("button", { name: "Actions for main", exact: true }).click();
  await page.getByRole("menuitem", { name: "Rename branch…", exact: true }).click();
  const renameDialog = page.getByRole("dialog", { name: "Rename branch", exact: true });
  await renameDialog.getByRole("textbox", { name: "Branch name", exact: true }).fill("taken-name");
  await renameDialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(renameDialog).toContainText("Branch name already exists");
  // No duplicate workspace banner error while or after cancelling the naming dialog.
  await renameDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(renameDialog).toBeHidden();
  await expect(dialog).not.toContainText("Updating branches failed");
  await expect(changed.getByRole("button", { name: /^src\/theme\.css/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Trigger New branch from here and fail inline, then cancel: no stale naming retry remains.
  await dialog.getByRole("button", { name: "Actions for main", exact: true }).click();
  await page.getByRole("menuitem", { name: "Create branch from here…", exact: true }).click();
  const createDialog = page.getByRole("dialog", { name: "New branch", exact: true });
  await createDialog
    .getByRole("textbox", { name: "Branch name", exact: true })
    .fill("taken-branch");
  await createDialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(createDialog).toContainText("Branch name already exists");
  await createDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).not.toContainText("Updating branches failed");
  await expect(changed.getByRole("button", { name: /^src\/theme\.css/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Trigger a failed Fetch: selected commit/file stays intact and banner exposes working Retry.
  const actions = dialog.getByRole("button", { name: "Working tree actions", exact: true });
  const fetchLead = dialog.getByRole("button", { name: /^Fetch(?:\s*\d+)?$/ });
  if (await fetchLead.isVisible()) await fetchLead.click();
  else {
    await actions.click();
    await page.getByRole("menuitem", { name: "Fetch", exact: true }).click();
  }
  await expect(dialog).toContainText("Fetching failed");
  await expect(changed.getByRole("button", { name: /^src\/theme\.css/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await dialog.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(dialog).not.toContainText("Fetching failed");
  await expect(changed.getByRole("button", { name: /^src\/theme\.css/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("graph scope, file filtering and keyboard resizing preserve Git context", async ({ page }) => {
  // The branch rail grows only while the workspace has room (at most its width minus 720 px).
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  const dialog = page.getByRole("dialog", { name: "Commit graph", exact: true });
  await dialog.getByRole("radio", { name: "Current branch", exact: true }).click();
  await expect(dialog.getByRole("radio", { name: "Current branch", exact: true })).toBeChecked();
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              gitFixtureCalls: { command: string; args: Record<string, unknown> }[];
            }
          ).gitFixtureCalls
            .filter((call) => call.command === "git_history")
            .slice(-1)[0]?.args.all,
      ),
    )
    .toBe(false);

  await dialog.getByRole("button", { name: "Filter changed files", exact: true }).click();
  const filter = page.getByRole("dialog", { name: "Filter changed files", exact: true });
  await filter.getByRole("searchbox", { name: "File or folder name" }).fill("theme");
  await expect(
    dialog.getByRole("grid", { name: "Changes", exact: true }).locator("[data-git-file]"),
  ).toHaveCount(1);
  await expect(dialog.getByRole("grid", { name: "Changes", exact: true })).toContainText(
    "theme.css",
  );
  await filter.getByRole("searchbox").press("Escape");
  await expect(filter).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Filter changed files", exact: true }),
  ).toBeFocused();
  const branchSash = dialog.getByRole("separator", { name: "Resize branches", exact: true });
  await branchSash.focus();
  const before = Number(await branchSash.getAttribute("aria-valuenow"));
  await branchSash.press("ArrowRight");
  expect(Number(await branchSash.getAttribute("aria-valuenow"))).toBeGreaterThan(before);
});

for (const appearance of ["dark", "light"] as const) {
  test(`graph layout in ${appearance} theme and reduced motion`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: appearance });
    await open(page);
    await page.evaluate((theme) => {
      document.documentElement.classList.toggle("theme-light", theme === "light");
    }, appearance);
    const dialog = page.getByRole("dialog", { name: "Commit graph", exact: true });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    const graph = dialog.getByRole("region", { name: "Commit graph", exact: true });
    await expect(graph.getByText("Author", { exact: true })).toBeVisible();
    await expect(graph.getByText("Date", { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`graph-${appearance}-wide.png`) });
    await page.setViewportSize({ width: 1100, height: 800 });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await expect(
      dialog.getByRole("button", { name: "Working tree actions", exact: true }),
    ).toBeVisible();
    await expect(graph.getByText("Date", { exact: true })).toBeVisible();
    await expect(graph.getByText("Author", { exact: true })).toBeHidden();
  });
}

test("fetch, pull, push, stage, unstage and stash run in the correct repository", async ({
  page,
}) => {
  await open(page);
  const dialog = page.getByRole("dialog", {
    name: "Commit graph",
    exact: true,
  });
  const actions = dialog.getByRole("button", { name: "Working tree actions", exact: true });
  for (const name of ["Fetch", "Pull", "Push"]) {
    // One sync action leads the header; the other two sit in the actions menu.
    const lead = dialog.getByRole("button", { name: new RegExp(`^${name}(?:\\s*\\d+)?$`) });
    if (await lead.isVisible()) await lead.click();
    else {
      await actions.click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    }
    await expect(actions).toBeEnabled();
  }
  for (const name of ["Stage all changes", "Unstage All Changes", "Stash"]) {
    await actions.click();
    await page.getByRole("menuitem", { name, exact: true }).click();
    await expect(actions).toBeEnabled();
  }
  const calls = await page.evaluate(
    () =>
      (
        window as unknown as {
          gitFixtureCalls: { command: string; args: Record<string, unknown> }[];
        }
      ).gitFixtureCalls,
  );
  for (const command of [
    "git_fetch",
    "git_pull",
    "git_push",
    "git_stage_all",
    "git_unstage_all",
    "git_stash",
  ])
    expect(calls.find((call) => call.command === command)?.args.cwd).toBe("/fixture");
});

test("local and origin branch deletion use separate actions", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Actions for develop", exact: true }).click();
  await page.getByText("Delete Branch…", { exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete branch?", exact: true })
    .getByRole("button", { name: "Delete branch", exact: true })
    .click();
  await expect(page.getByRole("button", { name: "Actions for develop", exact: true })).toHaveCount(
    0,
  );
  await page
    .getByRole("button", {
      name: "Actions for origin/feature/team",
      exact: true,
    })
    .click();
  await page.getByText("Delete from remote…", { exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete origin/feature/team from the remote?", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(
    page.getByRole("button", {
      name: "Actions for origin/feature/team",
      exact: true,
    }),
  ).toHaveCount(0);
  const calls = await page.evaluate(
    () =>
      (
        window as unknown as {
          gitFixtureCalls: { command: string; args: Record<string, unknown> }[];
        }
      ).gitFixtureCalls,
  );
  expect(calls.find((call) => call.command === "git_delete_branch")?.args).toMatchObject({
    cwd: "/fixture",
    name: "develop",
    force: false,
  });
  expect(calls.find((call) => call.command === "git_delete_remote_branch")?.args).toMatchObject({
    cwd: "/fixture",
    remote: "origin",
    name: "feature/team",
  });
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
});

test("commit context menu runs the changes, blame, GitHub and copy actions", async ({
  page,
  context,
  browserName,
}, testInfo) => {
  if (browserName === "webkit") {
    // WebKit cannot grant clipboard permissions through Playwright. Capture
    // the actual clipboard API payload; Chromium still checks its real clipboard.
    testInfo.annotations.push({
      type: "clipboard",
      description:
        "WebKit verifies clipboard API payloads with a fixture shim; Chromium verifies the real clipboard.",
    });
    await page.addInitScript(() => {
      let clipboardText = "";
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            clipboardText = text;
          },
          readText: async () => clipboardText,
        },
      });
    });
  } else {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  }
  await open(page);
  const dialog = page.getByRole("dialog", {
    name: "Commit graph",
    exact: true,
  });
  const row = dialog.getByRole("button").filter({ hasText: "Workspace change 39" });
  const pick = async (name: string) => {
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  await row.click({ button: "right" });
  for (const name of [
    "Open changes",
    "Open in blame",
    "Open on GitHub",
    "Checkout (Detached)",
    "Create branch…",
    "Create Tag…",
    "Cherry-Pick",
    "Revert Commit",
    "Reset Current Branch to Here",
    "Copy Commit ID",
    "Copy Commit Message",
  ])
    await expect(page.getByRole("menuitem", { name, exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("commit-menu.png") });
  await page.getByRole("menuitem", { name: "Open changes", exact: true }).click();
  await expect(
    dialog.getByRole("heading", { name: "Workspace change 39", exact: true }),
  ).toBeVisible();
  await pick("Open in blame");
  // The author sits in the blame entry's tooltip, next to the commit and its date.
  await dialog
    .getByRole("region", { name: "Blame at commit", exact: true })
    .getByRole("button")
    .first()
    .hover();
  await expect(page.getByRole("tooltip")).toContainText("Deniz Yılmaz");

  await pick("Copy Commit ID");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "0000000000000000000000000000000000000027",
  );
  await pick("Copy Commit Message");
  expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n")).toBe(
    "Workspace change 39\n\nFull commit body.",
  );
  await pick("Open on GitHub");
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as {
            gitFixtureCalls: {
              command: string;
              args: Record<string, unknown>;
            }[];
          }
        ).gitFixtureCalls.some((call) => call.command === "plugin:opener|open_url"),
      ),
    )
    .toBe(true);
  const calls = await page.evaluate(
    () =>
      (
        window as unknown as {
          gitFixtureCalls: { command: string; args: Record<string, unknown> }[];
        }
      ).gitFixtureCalls,
  );
  expect(calls.find((call) => call.command === "git_blame")?.args).toMatchObject({
    cwd: "/fixture",
    sha: "0000000000000000000000000000000000000027",
    relative: "src/workspace.tsx",
  });
  expect(calls.find((call) => call.command === "plugin:opener|open_url")?.args.url).toBe(
    "https://github.com/fixture/workspace/commit/0000000000000000000000000000000000000027",
  );
});

test("commit context menu Git actions run with the selected SHA", async ({ page }) => {
  await open(page);
  const dialog = page.getByRole("dialog", {
    name: "Commit graph",
    exact: true,
  });
  const row = dialog.getByRole("button").filter({ hasText: "Workspace change 39" });
  const pick = async (name: string) => {
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  for (const name of ["Checkout (Detached)", "Cherry-Pick", "Revert Commit"]) {
    await pick(name);
    await expect(
      dialog.getByRole("button", { name: "Working tree actions", exact: true }),
    ).toBeEnabled();
  }
  await pick("Create branch…");
  await page.getByRole("textbox", { name: "Branch name", exact: true }).fill("feature/from-commit");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Branch name", exact: true })).toHaveCount(0);
  await pick("Create Tag…");
  await page.getByRole("textbox", { name: "Tag name", exact: true }).fill("v2.0.0");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Tag name", exact: true })).toHaveCount(0);
  for (const name of ["Soft", "Mixed", "Hard"]) {
    await pick("Reset Current Branch to Here");
    await page.getByRole("menuitem", { name: new RegExp(`^${name}`) }).click();
    if (name === "Hard")
      await page
        .getByRole("dialog", { name: /^Hard reset to /u })
        .getByRole("button", { name: "Hard reset", exact: true })
        .click();
    await expect(
      dialog.getByRole("button", { name: "Working tree actions", exact: true }),
    ).toBeEnabled();
  }
  const calls = await page.evaluate(
    () =>
      (
        window as unknown as {
          gitFixtureCalls: { command: string; args: Record<string, unknown> }[];
        }
      ).gitFixtureCalls,
  );
  for (const command of [
    "git_checkout_commit",
    "git_cherry_pick",
    "git_revert",
    "git_create_branch_at",
    "git_create_tag",
    "git_reset",
  ])
    expect(calls.find((call) => call.command === command)?.args).toMatchObject({
      cwd: "/fixture",
      sha: "0000000000000000000000000000000000000027",
    });
  expect(
    calls.filter((call) => call.command === "git_reset").map((call) => call.args.mode),
  ).toEqual(["soft", "mixed", "hard"]);
});
async function open(page: import("@playwright/test").Page, conflict = false, large = false) {
  // Menus scale in from 94%. On a slow CI compositor that animation can sit at its first
  // frame while Playwright clicks, then finish under the still pointer: the row below the
  // click receives mouseenter and closes the open submenu. Settled geometry keeps clicks exact.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    `/tests/browser/source-control/git-workspace.html${conflict ? "?conflict" : large ? "?large" : ""}`,
    {
      waitUntil: "domcontentloaded",
    },
  );
  await page.getByRole("button", { name: "Graph", exact: true }).click();
  await page.getByRole("button", { name: "Open full graph", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Commit graph", exact: true });
  await expect(dialog).toBeVisible();
  // A workspace narrower than 960 px starts with the branch rail hidden; open it explicitly.
  const toggle = dialog.getByRole("button", { name: "Toggle branches", exact: true });
  // A history of thousands of commits needs longer than the default on a loaded runner.
  await expect(toggle).toBeVisible({ timeout: 30000 });
  if ((await toggle.getAttribute("aria-pressed")) === "false") await toggle.click();
  await expect(
    page.getByRole("button", { name: "Switch to feature/graph", exact: true }),
  ).toBeVisible({ timeout: 30000 });
}

test("large histories and file lists stay windowed; searching does not query Git", async ({
  page,
}, testInfo) => {
  await open(page, false, true);
  const dialog = page.getByRole("dialog", { name: "Commit graph", exact: true });
  const graph = dialog.getByRole("region", { name: "Commit graph", exact: true });
  await expect(graph.locator("li button.git-history-item").first()).toBeVisible();
  expect(await graph.locator("li button.git-history-item").count()).toBeLessThan(70);
  const changes = dialog.getByRole("grid", { name: "Changes", exact: true });
  await expect(changes.locator("[data-git-file]").first()).toBeVisible();
  expect(await changes.locator("[data-git-file]").count()).toBeLessThan(40);
  const historyCalls = () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            gitFixtureCalls: { command: string; args: Record<string, unknown> }[];
          }
        ).gitFixtureCalls.filter((call) => call.command === "git_history").length,
    );
  const before = await historyCalls();
  await dialog
    .getByRole("textbox", { name: "Search commits", exact: true })
    .fill("Workspace change 4999");
  await expect(graph.locator("li button.git-history-item")).toHaveCount(1);
  expect(await historyCalls()).toBe(before);
  await dialog.getByRole("textbox", { name: "Search commits", exact: true }).fill("");
  await dialog.getByRole("button", { name: "Filter changed files", exact: true }).click();
  const filter = page.getByRole("dialog", { name: "Filter changed files", exact: true });
  await filter.getByRole("searchbox").fill("feature-596");
  await expect(changes.locator("[data-git-file]")).toHaveCount(1);
  await expect(changes).toContainText("feature-596");
  await page.screenshot({ path: testInfo.outputPath("large-filtered.png") });
});

test("branch, commit and file comparison stay inside the panel", async ({ page }) => {
  await open(page);
  const dialog = page.getByRole("dialog", {
    name: "Commit graph",
    exact: true,
  });
  await dialog.getByRole("button").filter({ hasText: "Improve workspace navigation" }).click();
  await expect(dialog.getByRole("heading", { name: "Improve workspace navigation" })).toBeVisible();
  await dialog.getByRole("button").filter({ hasText: "src/theme.css" }).click();
  await expect(dialog.getByText("const after = true;", { exact: false })).toBeVisible();
  await dialog.getByRole("button", { name: /^Diff view:/ }).click();
  await page.getByRole("menuitemradio", { name: "Side-by-side view", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "Diff view: Side-by-side view", exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Full screen", exact: true }).click();
  const bounds = await dialog.boundingBox();
  expect(bounds?.x).toBe(0);
  expect(bounds?.width).toBe(page.viewportSize()?.width);
  await expect(dialog.getByRole("button", { name: "Restore window", exact: true })).toBeVisible();
});

test("switching branches and creating a branch from another ref", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Switch to feature/graph", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Switch to feature/graph", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", {
      name: "Actions for origin/feature/team",
      exact: true,
    })
    .click();
  await page.getByText("Create branch from here…", { exact: true }).click();
  await page.getByRole("textbox", { name: "Branch name", exact: true }).fill("feature/review");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Switch to feature/review", exact: true }),
  ).toBeVisible();
  const calls = await page.evaluate(
    () =>
      (
        window as unknown as {
          gitFixtureCalls: { command: string; args: Record<string, unknown> }[];
        }
      ).gitFixtureCalls,
  );
  expect(calls.find((call) => call.command === "git_create_branch_from")?.args).toMatchObject({
    reference: "origin/feature/team",
    name: "feature/review",
    cwd: "/fixture",
  });
});

test("edits a conflict result in the panel, stages it and continues the merge", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await open(page, true);
  await page
    .locator('[data-conflict="src/conflict.ts"]')
    .getByRole("button", { name: /^conflict\.ts/ })
    .click();
  await page.getByRole("separator", { name: "Resize inspector" }).press("End");
  const output = page.getByRole("textbox", {
    name: "Resolved output",
    exact: true,
  });
  await expect(output.locator(".cm-line").first()).toHaveText("const theme = 'system';");
  const workspace = page.locator(".conflict-workspace");
  // Inspector resizing settles asynchronously, especially in WebKit.
  await expect.poll(async () => (await workspace.boundingBox())?.width ?? 0).toBeGreaterThan(600);
  const ours = workspace.locator(".conflict-pane-ours");
  const theirs = workspace.locator(".conflict-pane-theirs");
  const result = workspace.locator(".conflict-pane-result");
  await expect(ours).toContainText("main");
  await expect(theirs).toContainText("feature/theme");
  await expect(ours.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
  await expect(theirs.locator(".cm-content")).toContainText("const theme = 'light';");
  const boxes = async () => {
    const rects = await Promise.all([
      ours.boundingBox(),
      result.boundingBox(),
      theirs.boundingBox(),
    ]);
    expect(rects.every(Boolean)).toBe(true);
    return rects as { x: number; y: number; width: number; height: number }[];
  };
  let [left, middle, right] = await boxes();
  expect(left.x).toBeLessThan(right.x);
  expect(left.y).toBe(right.y);
  expect(middle.y).toBeGreaterThan(left.y);
  await page.screenshot({ path: testInfo.outputPath("conflict-stacked.png") });
  await page.getByRole("radio", { name: "Side by side", exact: true }).click();
  [left, middle, right] = await boxes();
  expect(left.x).toBeLessThan(middle.x);
  expect(middle.x).toBeLessThan(right.x);
  expect(left.y).toBe(middle.y);
  await page.screenshot({ path: testInfo.outputPath("conflict-columns.png") });
  await expect(page.getByRole("button", { name: "Save and stage", exact: true })).toBeDisabled();
  await page
    .getByRole("group", { name: "Conflict 1 of 1", exact: true })
    .getByRole("button", { name: "Accept Incoming", exact: true })
    .click();
  await expect(output.locator(".cm-line").first()).toHaveText("const theme = 'light';");
  // CodeMirror owns select-all; DOM fill trips over the non-editable action widget in WebKit.
  await output.locator(".cm-line").first().click();
  await output.press("ControlOrMeta+a");
  await page.keyboard.insertText("const theme = 'merged';\n");
  await page.getByRole("radio", { name: "Result only", exact: true }).click();
  await expect(ours).toBeHidden();
  await expect(output.locator(".cm-line").first()).toHaveText("const theme = 'merged';");
  await page.getByRole("radio", { name: "Sources above", exact: true }).click();
  await expect(output.locator(".cm-line").first()).toHaveText("const theme = 'merged';");
  await page.setViewportSize({ width: 700, height: 900 });
  // The panes restack after the resize settles; measure once they have.
  await expect
    .poll(async () => {
      const [ours, result, theirs] = await boxes();
      return ours.y < theirs.y && theirs.y < result.y;
    })
    .toBe(true);
  await page.screenshot({ path: testInfo.outputPath("conflict-narrow.png") });
  await page.getByRole("button", { name: "Save and stage", exact: true }).click();
  await expect(output).toHaveCount(0);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  const calls = await page.evaluate(
    () =>
      (
        window as unknown as {
          gitFixtureCalls: { command: string; args: Record<string, unknown> }[];
        }
      ).gitFixtureCalls,
  );
  expect(calls.find((call) => call.command === "write_text_file")?.args).toMatchObject({
    path: "/fixture/src/conflict.ts",
    content: "const theme = 'merged';\n",
  });
  expect(calls.some((call) => call.command === "git_operation_continue")).toBe(true);
});

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`shared Git surfaces preserve current ref and inspector ${theme} ${width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page);
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const dialog = page.getByRole("dialog", { name: "Commit graph", exact: true });
    const graphPane = dialog.getByRole("region", { name: "Commit graph", exact: true });
    const inspectorPane = dialog.getByRole("complementary", {
      name: "Git inspector",
      exact: true,
    });
    const dialogBox = (await dialog.boundingBox())!;
    for (const pane of [graphPane, inspectorPane]) {
      const box = (await pane.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(dialogBox.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width + 1);
      expect(box.width).toBeGreaterThanOrEqual(pane === graphPane ? 180 : 300);
    }
    const ref = dialog.locator('[data-surface-ring="pane-outer"]').first();
    await expect(ref).toBeVisible();
    expect((await ref.boundingBox())!.height).toBe(16);
    await expect(ref).toHaveCSS("border-top-width", "0px");
    const workingTree = dialog.getByRole("button", { name: /^Working tree \d/ });
    await expect(workingTree).toHaveAttribute("aria-pressed", "true");
    await expect(workingTree).toHaveCSS("border-top-left-radius", "0px");
    await page.screenshot({
      path: testInfo.outputPath(`git-shared-${theme}-${width}-working.png`),
    });
    await dialog.getByRole("button").filter({ hasText: "Workspace change 39" }).click();
    await expect(
      dialog.getByRole("searchbox", { name: "Filter commit files", exact: true }),
    ).toBeVisible();
    const disclosure = dialog
      .locator('[data-surface-frame="pane"][data-surface-edge="bottom"]')
      .filter({ has: page.getByRole("searchbox", { name: "Filter commit files", exact: true }) });
    await expect(disclosure).toHaveCSS("border-bottom-width", "1px");
    await page.screenshot({
      path: testInfo.outputPath(`git-shared-${theme}-${width}-commit.png`),
    });
    const branches = dialog.getByRole("button", { name: "Toggle branches", exact: true });
    for (const visible of [false, true]) {
      await branches.click();
      await expect(branches).toHaveAttribute("aria-pressed", String(visible));
      for (const pane of [graphPane, inspectorPane]) {
        const box = (await pane.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width + 1);
        expect(box.width).toBeGreaterThanOrEqual(pane === graphPane ? 180 : 300);
      }
      const filter = dialog.getByRole("searchbox", { name: "Filter commit files", exact: true });
      await expect(filter).toBeInViewport({ ratio: 1 });
      await filter.focus();
      await expect(filter).toBeFocused();
      if (visible) {
        const branch = dialog.getByRole("button", {
          name: "Switch to feature/graph",
          exact: true,
        });
        await expect(branch).toBeInViewport({ ratio: 1 });
        await branch.focus();
        await expect(branch).toBeFocused();
      }
      await page.screenshot({
        path: testInfo.outputPath(`git-shared-${theme}-${width}-branches-${visible}.png`),
      });
    }
  });
}

for (const { theme, width } of themeByWidth([800, 1280]))
  test(`git picker root keeps range selection ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/tests/browser/source-control/git-workspace.html?action-feedback");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const list = page.getByRole("grid", { name: "Changes", exact: true });
    await expect(list).toHaveAttribute("aria-multiselectable", "true");
    const files = list.locator("[data-git-file]");
    await expect(files).toHaveCount(2);
    await files.first().click();
    await files.first().press("Shift+ArrowDown");
    await expect(list.locator('[role="row"][aria-selected="true"]')).toHaveCount(2);
    await expect(files.last()).toBeFocused();
    await page.screenshot({ path: `temp/verification/picker-roots/git-${theme}-${width}.png` });
    await files.last().press("Escape");
    await expect(list.locator('[role="row"][aria-selected="true"]')).toHaveCount(1);
    await expect(files.last()).toBeFocused();
  });
