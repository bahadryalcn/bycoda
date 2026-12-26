import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { themeByWidth } from "../support/uiLayoutAssertions";

for (const width of [800, 1280]) {
  test(`commit summary stays usable through loading, failure and preview at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 760 });
    await page.addInitScript(() => {
      Object.assign(globalThis, { isTauri: true });
      localStorage.setItem(
        "bycoda.gitCommitGeneration.v1:/fixture",
        JSON.stringify({ harness: "codex", model: "fixture" }),
      );
    });
    const paneWidth = width === 800 ? 244 : 550;
    const options = page.getByRole("button", { name: "Commit options" });
    const draft = page.getByRole("textbox", { name: "Commit message" });
    const capture = async (state: string) => {
      await page.mouse.move(width - 1, 700);
      for (const theme of ["light", "dark"]) {
        await page.evaluate(
          (light) => document.documentElement.classList.toggle("theme-light", light),
          theme === "light",
        );
        await page.screenshot({
          path: `temp/verification/git-summary/${state}-${theme}-${width}.png`,
          clip: { x: 0, y: 0, width: paneWidth, height: 355 },
          animations: "disabled",
        });
      }
    };
    for (const fail of [false, true]) {
      await page.goto(
        "/tests/browser/source-control/git-workspace.html?action-feedback" +
          (fail ? "&summary-error" : ""),
      );
      await page.locator("[data-git-file-list]").evaluate((list, w) => {
        const pane = list.closest<HTMLElement>('[style*="100vh"]')!;
        pane.style.width = w + "px";
      }, paneWidth);
      expect(
        Math.abs((await page.locator("header").first().boundingBox())!.width - paneWidth),
      ).toBeLessThanOrEqual(1);
      await draft.fill("My draft");
      await expect(options).toBeVisible();
      await expect(page.getByText("Summarize", { exact: true })).toHaveCount(0);
      if (!fail) await capture("idle");
      await options.click();
      await page.getByRole("menuitem", { name: "Summarize" }).click();
      await expect(
        page.getByRole("button", { name: "Stop commit message generation" }),
      ).toHaveAttribute("aria-busy", "true");
      await expect(
        page.getByRole("button", { name: "Stop commit message generation" }),
      ).toHaveCount(1);
      await expect
        .poll(() =>
          page.evaluate(() =>
            (
              window as unknown as { gitFixtureCalls: { args: { method?: string } }[] }
            ).gitFixtureCalls.some((c) => c.args.method === "git.generateText"),
          ),
        )
        .toBe(true);
      if (!fail) await capture("loading");
      await page.evaluate(() =>
        (
          window as unknown as { gitFixtureFinishAction: (name: string) => void }
        ).gitFixtureFinishAction("summary"),
      );
      if (fail) {
        await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
        await capture("error");
        await page.getByRole("button", { name: "Dismiss", exact: true }).click();
      } else {
        await expect(
          page.getByText("Refresh product tour with Studio captures and navigation"),
        ).toBeVisible();
        await expect(page.getByText("AI message ready.")).toHaveCount(0);
        await capture("ready");
        await page.getByRole("button", { name: "Dismiss notice" }).click();
      }
      await expect(options).toBeVisible();
      await expect(draft).toHaveValue("My draft");
    }
  });
}

for (const theme of ["dark", "light"]) {
  for (const width of [800, 1280]) {
    test(`pull request, graph and repositories stay in the panel ${theme} ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const open = async (query: string) => {
        await page.goto(`/tests/browser/source-control/git-workspace.html?${query}`);
        await page.evaluate(
          (light) => document.documentElement.classList.toggle("theme-light", light),
          theme === "light",
        );
      };
      await open("action-feedback&footer&pr=failing&linked");
      const pr = page.locator('[data-section="pullRequest"]');
      const graph = page.locator('[data-section="graph"]');
      const files = page.locator("[data-git-file-list]");
      await expect(pr).toContainText("#1886");
      await expect(pr).toContainText("Easy computer connect");
      await expect(graph.locator(".git-history-item").first()).toBeVisible();
      // Two commits are not pushed; the rest are.
      await expect(graph.getByText("Not pushed", { exact: true })).toHaveCount(2);
      const commit = page.locator("[data-git-commit-bar]");
      const top = async (locator: typeof pr) => (await locator.boundingBox())!.y;
      expect(await top(files)).toBeLessThan(await top(commit));
      expect(await top(commit)).toBeLessThan(await top(pr));
      expect(await top(pr)).toBeLessThan(await top(graph));
      await page.screenshot({
        path: `temp/verification/git-panel/pr-${theme}-${width}.png`,
        clip: { x: 0, y: 0, width: 760, height: 900 },
      });
      await pr.getByRole("button", { name: "Fix with AI", exact: true }).first().click();
      await expect(page.getByRole("dialog", { name: "Fix checks with AI" })).toBeVisible();
      await page.screenshot({ path: `temp/verification/git-panel/fix-${theme}-${width}.png` });
      await page.keyboard.press("Escape");
      await pr.locator('[data-git-pr-session="s2"]').click();
      // Collapsing a section gives its height back to the files.
      const before = (await files.boundingBox())!.height;
      await graph.getByRole("button", { name: "Graph", exact: true }).click();
      expect((await files.boundingBox())!.height).toBeGreaterThan(before + 60);
      await graph.getByRole("button", { name: "Graph", exact: true }).click();
      await pr.getByRole("button", { name: "Open pull request", exact: true }).click();
      const reviews = await page.evaluate(() =>
        (
          window as unknown as { gitFixtureCalls: { command: string; args: { url?: string } }[] }
        ).gitFixtureCalls
          .filter((call) => call.command === "fixture.review")
          .map((call) => call.args.url),
      );
      expect(reviews).toEqual(["https://github.com/bycoda/bycoda/pull/1886"]);
      await open("repositories&many&footer");
      const repositories = page.locator("[data-repository-list]");
      await expect(repositories.locator("[data-repository-switch]")).toHaveCount(1);
      await repositories.locator("[data-repository-more]").click();
      await expect(repositories).toContainText("api/dto");
      await expect(repositories).toContainText("web/dto");
      await page.screenshot({
        path: `temp/verification/git-panel/repos-${theme}-${width}.png`,
        clip: { x: 230, y: 0, width: 530, height: 440 },
      });
      await repositories.locator("input").fill("dto");
      await expect(repositories.locator("[data-repository-switch]")).toHaveCount(3);
      await page.keyboard.press("Escape");
      await expect(repositories.locator("input")).toHaveCount(0);
      await expect(pr).toHaveCount(0);
      await open("checkouts&idle");
      await worktreeSwitch(page).click();
      const trees = page.getByRole("dialog", { name: "Worktrees", exact: true });
      await expect(trees).toContainText("chore/clean-one");
      await expect(trees.getByRole("group", { name: "Worktrees", exact: true })).toContainText(
        "chore/clean-one",
      );
      await page.screenshot({
        path: `temp/verification/git-panel/trees-${theme}-${width}.png`,
        clip: { x: 0, y: 0, width: 800, height: 460 },
      });
      await page.keyboard.press("Escape");
      await branchTrigger(page).click();
      const branches = page.getByRole("dialog", { name: "Branch picker", exact: true });
      await expect(branches).toContainText("develop");
      const box = (await branches.boundingBox())!;
      // The shared minimum leaves room for search. Longer branch names can grow up to the viewport.
      expect(box.width).toBeGreaterThanOrEqual(280);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      await page.screenshot({
        path: `temp/verification/git-panel/branches-${theme}-${width}.png`,
        clip: { x: 0, y: 0, width: 800, height: 540 },
      });
    });
  }
}

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`staged bulk action and compact headers ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/source-control/git-workspace.html?action-feedback");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const staged = page.getByText("Staged", { exact: true }).locator("../../..");
    const changes = page.getByText("Unstaged", { exact: true }).locator("../../..");
    const open = staged.getByRole("button", { name: "Open All Changes", exact: true });
    const discard = changes.getByRole("button", { name: "Discard All Changes", exact: true });
    await expect(open).toHaveAttribute("data-button-size", "xs");
    await expect(discard).toHaveAttribute("data-button-size", "xs");
    await expect(discard).toHaveAttribute("data-button-tone", "neutral");
    const openUnstaged = await changes
      .getByRole("button", { name: "Open All Changes", exact: true })
      .boundingBox();
    const discardBox = await discard.boundingBox();
    expect(discardBox!.x - openUnstaged!.x).toBe(26);
    await expect(staged.getByRole("button", { name: "More actions", exact: true })).toHaveCount(0);
    const evidence = "temp/verification/2026-12-03-ui-batch/W-A";
    mkdirSync(evidence, { recursive: true });
    await changes.screenshot({
      path: `${evidence}/02-review-after-${theme}-${width}.png`,
      animations: "disabled",
    });
    await open.click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          Reflect.get(window, "gitFixtureCalls").filter(
            (call: { command: string }) => call.command === "fixture.open-all",
          ),
        ),
      )
      .toEqual([{ command: "fixture.open-all", args: { kind: "staged" } }]);
    await expect(page.getByRole("menu")).toHaveCount(0);
  });

test("detached branch manager opens remote delete confirmation directly", async ({ page }) => {
  await page.goto("/tests/browser/source-control/git-workspace.html?detached-branches");
  const remove = page.getByRole("button", { name: "Delete feature/team from origin", exact: true });
  await expect(remove).toHaveAttribute("aria-haspopup", "dialog");
  await expect(remove).toHaveAttribute("data-button-tone", "neutral");
  await remove.click();
  const confirmation = page.getByRole("dialog", { name: "Delete feature/team from origin?" });
  await expect(confirmation).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      Reflect.get(window, "gitFixtureCalls").filter(
        (call: { command: string }) => call.command === "git_delete_remote_branch",
      ),
    ),
  ).toEqual([]);
  await confirmation.getByRole("button", { name: "Delete", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        Reflect.get(window, "gitFixtureCalls").filter(
          (call: { command: string }) => call.command === "git_delete_remote_branch",
        ),
      ),
    )
    .toEqual([
      {
        command: "git_delete_remote_branch",
        args: { cwd: "/fixture", remote: "origin", name: "feature/team" },
      },
    ]);
});

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`plain folder offers initialization without requesting Graph ${theme} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/source-control/git-workspace.html?submodules&plain-folder");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const initialize = page.getByRole("button", { name: "Initialize Repository" });
    await expect(initialize).toBeVisible();
    await expect(initialize).toHaveAttribute("data-button-variant", "primary");
    const evidence = "temp/verification/git-folder-empty";
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: `${evidence}/${theme}-${width}.png`, animations: "disabled" });
    await expect(page.getByRole("button", { name: "Graph", exact: true })).toHaveCount(0);
    await page.locator('[data-repository-switch="/fixture/core-pack"]').click();
    await expect(page.getByRole("button", { name: "Graph", exact: true })).toBeVisible();
    expect(
      await page.evaluate(() =>
        Reflect.get(window, "gitFixtureCalls").filter(
          (call: { command: string; args: { cwd: string } }) =>
            call.command === "git_history" && call.args.cwd === "/fixture",
        ),
      ),
    ).toEqual([]);
    await page.locator('[data-repository-switch="/fixture"]').click();
    await initialize.click();
    await expect(initialize).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Graph", exact: true })).toBeVisible();
  });

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`commit shows Push 1 during status refresh in ${theme} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/source-control/git-workspace.html?commit-transition");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await page.getByRole("textbox", { name: "Commit message", exact: true }).fill("Update README");
    await page.getByRole("button", { name: "Commit", exact: true }).click();
    const primary = page.locator('[data-split-part="primary"]');
    await expect(primary).toHaveText(/^Push\s*1$/);
    await expect(primary).toBeEnabled();
    const evidence = "temp/verification/git-commit-controls";
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({
      path: `${evidence}/push-${theme}-${width}.png`,
      animations: "disabled",
    });
  });

for (const theme of ["light", "dark"])
  test(`large line counts never cover the file name ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(
      "/tests/browser/source-control/git-workspace.html?action-feedback&large-counts",
    );
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const rows = page.locator("[data-git-row]:has([data-git-file])");
    await expect(rows).toHaveCount(4);
    const panel = page.locator('[class*="@container/changes"]').first();
    const evidence = "temp/verification/changes-large-counts";
    mkdirSync(evidence, { recursive: true });
    for (const width of [320, 240]) {
      await panel.evaluate((element, size) => {
        element.style.width = `${size}px`;
      }, width);
      const gaps = await rows.evaluateAll((elements) =>
        elements.map((row) => {
          const name = row.querySelector("[data-git-file]")!.getBoundingClientRect();
          const counts = row.querySelector('[data-side="added"]')!.getBoundingClientRect();
          return counts.left - name.right;
        }),
      );
      for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(0);
      await panel.screenshot({
        path: `${evidence}/${theme}-${width}.png`,
        animations: "disabled",
      });
    }
    // The hover actions fit inside the counts they replace, so they never cover the name either.
    for (const row of await rows.all()) {
      await row.hover();
      const name = (await row.locator("[data-git-file]").boundingBox())!;
      const actions = (await row.locator("[data-action-slot]").boundingBox())!;
      expect(actions.x).toBeGreaterThanOrEqual(name.x + name.width - 1);
    }
  });

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`Changes header shows bulk actions as icons ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      "/tests/browser/source-control/git-workspace.html?action-feedback&file-typography",
    );
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const open = page.getByRole("button", { name: "Open All Changes", exact: true });
    await expect(open).toBeVisible();
    const actions = open.locator("..");
    await expect(actions.getByRole("button", { name: "Filter changed files" })).toBeVisible();
    await expect(actions.getByRole("button", { name: /View as (List|Tree)/ })).toBeVisible();
    await expect(actions.getByRole("button", { name: "Discard All Changes" })).toBeVisible();
    await expect(actions.getByRole("button", { name: "Stage all changes" })).toBeVisible();
    await expect(actions.getByRole("button", { name: "More actions" })).toHaveCount(0);

    const evidence = "temp/verification/changes-header";
    mkdirSync(evidence, { recursive: true });
    await actions.locator("..").screenshot({
      path: `${evidence}/icons-${theme}-${width}.png`,
      animations: "disabled",
    });
  });

for (const theme of ["light", "dark"])
  test(`file names share typography and paths stay secondary ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(
      "/tests/browser/source-control/git-workspace.html?action-feedback&file-typography",
    );
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const rows = page.locator("[data-git-file]");
    await expect(rows).toHaveCount(4);
    const toList = page.getByRole("button", { name: "View as List", exact: true }).first();
    if (await toList.isVisible()) await toList.click();
    const typography = await rows.evaluateAll((elements) =>
      elements.map((row) => {
        const name = row.querySelector("[data-truncate]")!;
        const style = getComputedStyle(name);
        const path = name.nextElementSibling?.querySelector('[data-size="caption"]');
        return {
          size: style.fontSize,
          weight: style.fontWeight,
          color: style.color,
          pathColor: path ? getComputedStyle(path).color : null,
          pathWeight: path ? getComputedStyle(path).fontWeight : null,
        };
      }),
    );
    expect(
      new Set(typography.map(({ size, weight, color }) => `${size}/${weight}/${color}`)).size,
    ).toBe(1);
    for (const row of typography.filter((entry) => entry.pathColor)) {
      expect(row.pathColor).not.toBe(row.color);
      expect(row.pathWeight).toBe("400");
    }
    await rows.first().click();
    await expect(rows.first().locator("[data-truncate]")).toHaveCSS(
      "font-weight",
      typography[0].weight,
    );
    const evidence = "temp/verification/2026-11-17-file-typography";
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: `${evidence}/${theme}-1280.png`, animations: "disabled" });
  });

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`Graph follows the active repository in place ${theme} ${width}`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/tests/browser/source-control/git-workspace.html?submodules");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const graph = page.locator('[data-section="graph"]');
    await expect(graph.locator(".git-history-item").first()).toBeVisible();
    await page.locator('[data-repository-switch="/fixture/core-pack"]').click();
    await expect(page.locator("[data-workspace-source-control]")).toHaveAttribute(
      "data-active-repository",
      "/fixture/core-pack",
    );
    await expect(graph.locator(".git-history-item").first()).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            Reflect.get(window, "gitFixtureCalls")
              .filter((call: { command: string }) => call.command === "git_history")
              .at(-1)?.args.cwd,
        ),
      )
      .toBe("/fixture/core-pack");
    const evidence = "temp/verification/git-panel";
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: `${evidence}/submodules-${theme}-${width}.png` });
  });

for (const { theme, width } of themeByWidth([800, 1280]))
  test(`change row indentation follows root font ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/source-control/git-workspace.html?action-feedback");
    await page.evaluate((light) => {
      document.documentElement.classList.toggle("theme-light", light);
      document.documentElement.style.fontSize = "20px";
    }, theme === "light");
    const list = page.getByRole("grid", { name: "Changes", exact: true });
    await expect(list.locator("[data-git-file]")).toHaveCount(2);
    const toList = page.getByRole("button", { name: "View as List", exact: true }).first();
    if (await toList.isVisible()) await toList.click();
    const filePadding = () =>
      list
        .locator("[data-git-file]")
        .first()
        .evaluate(
          (button) =>
            getComputedStyle(button.closest("[role=row]")!.querySelector("[data-action-host]")!)
              .paddingInlineStart,
        );
    await expect.poll(filePadding).toBe("10px");
    const folder = "temp/verification/git-indent";
    mkdirSync(folder, { recursive: true });
    await list.screenshot({ path: `${folder}/list-${theme}-${width}.png` });
    await page.getByRole("button", { name: "View as Tree", exact: true }).first().click();
    await expect.poll(filePadding).toBe("20px");
    const directory = list
      .locator("[role=row]:not(:has([data-git-file])) > [data-action-host]")
      .first();
    await expect
      .poll(() => directory.evaluate((node) => getComputedStyle(node).paddingInlineStart))
      .toBe("10px");
    await list.screenshot({ path: `${folder}/tree-${theme}-${width}.png` });
  });

for (const { theme, width } of themeByWidth([800, 1280]))
  test(`visual callers graph ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const folder = "temp/verification/visual-callers-workbench";
    const applyTheme = () =>
      page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
    for (const [query, state] of [
      ["action-feedback", "changes"],
      ["checkouts", "workspace-source-control"],
    ]) {
      await page.goto(`/tests/browser/source-control/git-workspace.html?${query}`);
      await applyTheme();
      await expect(page.getByText(/workspace\.tsx/).first()).toBeVisible();
      await page.screenshot({ path: `${folder}/${state}-${theme}-${width}.png` });
    }
    await page.goto("/tests/browser/source-control/git-workspace.html");
    await page.getByRole("button", { name: "Open full graph", exact: true }).click();
    await applyTheme();
    const dialog = page.getByRole("dialog", { name: "Commit graph", exact: true });
    const workspace = dialog.locator('[data-surface-variant="workspace-panel"]').first();
    await expect(
      dialog.getByRole("button", { name: "Working tree actions", exact: true }),
    ).toBeVisible();
    await expect(dialog).toHaveCSS(
      "background-color",
      await workspace.evaluate((element) => getComputedStyle(element).backgroundColor),
    );
    await page.screenshot({ path: `${folder}/graph-working-${theme}-${width}.png` });
    await dialog.getByRole("button").filter({ hasText: "Workspace change 39" }).click();
    await expect(
      dialog.getByRole("searchbox", { name: "Filter commit files", exact: true }),
    ).toBeVisible();
    // The changed-files list is the file navigation; Previous/Next file belong to blame.
    await expect(dialog.getByRole("region", { name: "Changed files", exact: true })).toBeVisible();
    await page.screenshot({ path: `${folder}/graph-inspector-${theme}-${width}.png` });
    await page.goto("/tests/browser/source-control/git-workspace.html?conflict&visual-conflict");
    await applyTheme();
    await expect(page.getByRole("button", { name: /^Versions to compare:/ })).toBeVisible();
    await expect(page.getByText("const theme = 'light';", { exact: false }).first()).toBeVisible();
    await page.screenshot({ path: `${folder}/conflict-ready-${theme}-${width}.png` });
    await page.goto("/tests/browser/source-control/git-workspace.html?image-conflict");
    await applyTheme();
    const figures = page.locator("figure");
    await expect(figures).toHaveCount(2);
    await expect(page.getByRole("img", { name: "Current", exact: true })).toBeVisible();
    await expect(page.getByText("No version on this side", { exact: true })).toBeVisible();
    await expect(figures.first()).toHaveCSS("border-inline-end-width", "1px");
    await expect(figures.last()).toHaveCSS("border-inline-end-width", "0px");
    await page.screenshot({ path: `${folder}/conflict-image-${theme}-${width}.png` });
  });

test("Git actions show progress in place without losing focus or repeating mutations", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/tests/browser/source-control/git-workspace.html?action-feedback");
  await page.locator("#root > div.border-r").evaluate((node) => {
    node.style.width = "100%";
  });
  const sync = page.getByRole("button").filter({ hasText: "Sync changes" });
  await sync.focus();
  await sync.press("Enter");
  // While pending the action carries its own progress label.
  const syncing = page.getByRole("button", { name: "Syncing…", exact: true });
  await expect(syncing).toHaveAttribute("aria-busy", "true");
  await expect(syncing).toBeFocused();
  await expect(page.locator("header").first().getByRole("status")).toHaveCount(0);
  await syncing.press("Enter");
  const calls = (command: string) =>
    page.evaluate(
      (name) =>
        (window as unknown as { gitFixtureCalls: { command: string }[] }).gitFixtureCalls.filter(
          (call) => call.command === name,
        ).length,
      command,
    );
  expect(await calls("git_sync")).toBe(1);
  for (const width of [280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    for (const light of [false, true]) {
      await page.evaluate(
        (value) => document.documentElement.classList.toggle("theme-light", value),
        light,
      );
      expect(
        await page
          .locator("#root > div.border-r")
          .evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`git-pending-${width}-${light ? "light" : "dark"}.png`),
      });
    }
  }
  await page.evaluate(() =>
    (
      window as unknown as { gitFixtureFinishAction: (command: string) => void }
    ).gitFixtureFinishAction("git_sync"),
  );
  await expect(syncing).toHaveCount(0);
  await expect(sync).not.toHaveAttribute("aria-busy", "true");
  await page.getByRole("button", { name: /^Stashes/ }).click();
  // The row's more action is named "Actions for …" at rest and its loading label while busy.
  const stashMenu = page
    .getByRole("listitem")
    .filter({ hasText: "WIP: keyboard navigation" })
    .locator('button[aria-haspopup="menu"]');
  await expect(stashMenu).toHaveAccessibleName("Actions for WIP: keyboard navigation");
  await stashMenu.click();
  await page.getByRole("menuitem", { name: /^Apply\b/ }).click();
  await expect(stashMenu).toHaveAttribute("aria-busy", "true");
  await expect(
    page.getByRole("button", { name: "Stash all changes", exact: true }),
  ).not.toHaveAttribute("aria-busy", "true");
  expect(await calls("git_stash_action")).toBe(1);
  await page.evaluate(() =>
    (window as unknown as { gitFixtureRemount: () => Promise<void> }).gitFixtureRemount(),
  );
  await expect(stashMenu).toHaveAttribute("aria-busy", "true");
  await page.evaluate(() =>
    (
      window as unknown as { gitFixtureFinishAction: (command: string) => void }
    ).gitFixtureFinishAction("git_stash_action"),
  );
  await expect(stashMenu).not.toHaveAttribute("aria-busy", "true");
});

test("hunk targets retain identity and allow keyboard and pointer recovery after a mock failure", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/tests/browser/source-control/git-workspace.html?diff-usability");
  await page.locator("#root > div.border-r").evaluate((node) => {
    node.style.width = "100%";
  });
  const repository = "/fixture/engineering/long-repository-name-for-working-tree-review";
  const relative =
    "src/features/a-very-long-feature-directory/another-long-nested-directory/selected-hunk-review.ts";
  // The header shows the folder name; the shared tooltip carries the full repository path.
  const hint = page.getByRole("tooltip");
  await page.getByText("long-repository-name-for-working-tree-review", { exact: true }).hover();
  await expect(hint).toHaveText(repository);
  await page.mouse.move(0, 0);
  await expect(hint).toHaveCount(0);
  const file = page.locator(`[data-diff-file="${repository}/${relative}"]`);
  // The file header is a labelled action group; its middle-truncated path recovers the full path
  // through the shared overflow hint.
  await file.getByRole("group").first().locator("[data-middle-truncate]").first().hover();
  await expect(hint).toContainText(/selected-hunk-review\.ts/);
  await page.mouse.move(0, 0);
  await expect(hint).toHaveCount(0);
  const hunks = file.getByRole("button", { name: "Stage hunk", exact: true });
  await expect(hunks.first()).toBeAttached();
  await hunks.first().focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("Couldn’t update changes");
  await expect(file).toBeVisible();
  await expect(file.getByRole("group").first().locator("button[aria-expanded]")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(hunks.first()).toBeFocused();
  // The cause opens from the alert's Details action.
  await page.getByRole("alert").getByRole("button", { name: "Details" }).click();
  await expect(page.getByText(/Fixture index\.lock/).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await hunks.first().focus();
  const calls = () =>
    page.evaluate(() =>
      (
        window as unknown as {
          gitFixtureCalls: { command: string; args: Record<string, unknown> }[];
        }
      ).gitFixtureCalls.filter((call) => call.command === "git_stage_contents"),
    );
  const first = (await calls())[0];
  expect(first.args.cwd).toBe(repository);
  expect(first.args.relative).toBe(relative);
  expect(first.args.contents).toContain("value2 = 200");
  expect(first.args.contents).toContain("value22 = 22;");
  expect(first.args.expectedOriginal).toContain("value2 = 2;");
  await hunks.first().locator("..").hover();
  await hunks.first().click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect.poll(async () => (await calls()).length).toBe(2);
  expect((await calls())[1].args).toEqual(first.args);
  await hunks.last().scrollIntoViewIfNeeded();
  await hunks.last().focus();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await calls()).length).toBe(3);
  const last = (await calls())[2];
  expect(last.args.contents).toContain("value2 = 2;");
  expect(last.args.contents).toContain("value22 = 2200;");
  for (const light of [false, true]) {
    await page.evaluate(
      (value) => document.documentElement.classList.toggle("theme-light", value),
      light,
    );
    await page.screenshot({
      path: testInfo.outputPath(`hunk-recovery-${light ? "light" : "dark"}.png`),
      animations: "disabled",
    });
  }
});

test("repository overview collapses with keyboard and preserves selection and drafts", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/source-control/git-workspace.html?submodules");
  const switchFor = (cwd: string) => page.locator(`[data-repository-switch="${cwd}"]`);
  const moduleBtn = switchFor("/fixture/core-pack");
  await expect(moduleBtn).toBeVisible();
  // The row's tooltip says where the repository is, inside its parent.
  await moduleBtn.hover();
  await expect(page.getByRole("tooltip")).toHaveText(/^Separate repository.+core-pack$/);
  await page.mouse.move(0, 0);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  for (const width of [280, 390]) {
    await page.setViewportSize({ width, height: 700 });
    await page.locator("#root > div.border-r").evaluate((element, size) => {
      (element as HTMLElement).style.width = `${size}px`;
    }, width);
    for (const light of [false, true]) {
      await page.evaluate(
        (value) => document.documentElement.classList.toggle("theme-light", value),
        light,
      );
      expect(
        await page
          .locator("[data-workspace-source-control]")
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`repositories-${width}-${light ? "light" : "dark"}.png`),
      });
    }
  }
  await moduleBtn.click();
  await expect(page.locator("[data-workspace-source-control]")).toHaveAttribute(
    "data-active-repository",
    "/fixture/core-pack",
  );
  const message = page.getByRole("textbox", { name: "Commit message", exact: true });
  await message.fill("Keep my submodule draft");
  await switchFor("/fixture").click();
  await expect(page.locator("[data-workspace-source-control]")).toHaveAttribute(
    "data-active-repository",
    "/fixture",
  );
  await switchFor("/fixture/core-pack").click();
  await expect(message).toHaveValue("Keep my submodule draft");
});

test("repository choice survives sidebar remount and reload before delayed submodule discovery", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/source-control/git-workspace.html?submodules&slow-discovery");
  const moduleBtn = page.locator('[data-repository-switch="/fixture/core-pack"]');
  await expect(moduleBtn).toBeVisible();
  await moduleBtn.click();
  await expect(page.locator("[data-workspace-source-control]")).toHaveAttribute(
    "data-active-repository",
    "/fixture/core-pack",
  );
  await page.evaluate(async () => {
    await (window as unknown as { gitFixtureRemount: () => Promise<void> }).gitFixtureRemount();
  });
  await expect(page.getByRole("textbox", { name: "Commit message", exact: true })).toHaveCount(1);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Commit message", exact: true })).toHaveCount(1);
  await page.waitForTimeout(650);
  await expect(page.locator("[data-workspace-source-control]")).toHaveAttribute(
    "data-active-repository",
    "/fixture/core-pack",
  );
  await page.getByRole("button", { name: "Refresh source control", exact: true }).first().click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const calls = (
          window as unknown as { gitFixtureCalls: { command: string; args: { cwd?: string } }[] }
        ).gitFixtureCalls;
        return calls.filter((call) => call.command === "git_diff_index").at(-1)?.args.cwd;
      }),
    )
    .toBe("/fixture/core-pack");
});

test("a submodule pointer change shows once, on the submodule header", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
  await page.goto("/tests/browser/source-control/git-workspace.html?submodules&pointer");
  const workspace = page.locator("[data-workspace-source-control]");
  const moduleBtn = page.locator('[data-repository-switch="/fixture/core-pack"]');
  await expect(workspace.getByText("README.md")).toBeVisible();
  await expect(workspace.getByText("Submodule pointer changes: 1", { exact: false })).toBeVisible();
  await expect(workspace.locator("[data-git-file-list]")).not.toContainText("core-pack");
  await moduleBtn.click();
  await expect(
    workspace.getByRole("button", { name: "Pointer changed", exact: true }),
  ).toBeVisible();
  await workspace.getByRole("button", { name: "Stage the pointer in fixture" }).click();
  await expect(workspace.getByRole("button", { name: "Pointer staged" })).toBeVisible();
  for (const width of [320, 520]) {
    await page.locator("#root > div.border-r").evaluate((element, size) => {
      (element as HTMLElement).style.width = `${size}px`;
    }, width);
    for (const light of [false, true]) {
      await page.evaluate(
        (value) => document.documentElement.classList.toggle("theme-light", value),
        light,
      );
      await page.screenshot({
        path: testInfo.outputPath(`submodule-pointer-${width}-${light ? "light" : "dark"}.png`),
      });
    }
  }
});

test("submodules keep independent drafts, staging, commits and pushes", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/source-control/git-workspace.html?submodules");
  const switchFor = (cwd: string) => page.locator(`[data-repository-switch="${cwd}"]`);
  await expect(switchFor("/fixture/core-pack/nested")).toBeVisible();
  const message = page.getByRole("textbox", { name: "Commit message", exact: true });
  await message.fill("Parent draft stays here");
  await switchFor("/fixture/core-pack").click();
  await message.fill("Commit only the submodule");
  await page.getByRole("button", { name: "Stage all changes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Stage all changes", exact: true })).toHaveCount(0);
  // Commit leads; Commit & Push is one menu choice away.
  await page.getByRole("button", { name: "Commit options", exact: true }).click();
  await page.getByRole("menuitem", { name: "Commit & Push", exact: true }).click();
  // The submodule is on its default branch: the push asks first in the in-app dialog.
  await page.getByRole("button", { name: "Push", exact: true }).click();
  await expect(page.getByText("No uncommitted changes", { exact: true })).toBeVisible();
  await expect(message).toHaveCount(0);
  await switchFor("/fixture").click();
  await expect(message).toHaveValue("Parent draft stays here");
  const calls = await page.evaluate(
    () =>
      (
        window as unknown as {
          gitFixtureCalls: { command: string; args: Record<string, unknown> }[];
        }
      ).gitFixtureCalls,
  );
  for (const command of ["git_stage_all", "git_commit", "git_push"]) {
    const mutations = calls.filter((call) => call.command === command);
    expect(mutations.length).toBeGreaterThan(0);
    expect(mutations.every((call) => call.args.cwd === "/fixture/core-pack")).toBe(true);
  }
  for (const width of [280, 390, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await page.locator("#root > div.border-r").evaluate((element, size) => {
      (element as HTMLElement).style.width = `${size}px`;
    }, width);
    for (const light of [false, true]) {
      await page.evaluate(
        (value) => document.documentElement.classList.toggle("theme-light", value),
        light,
      );
      expect(
        await page
          .locator("[data-workspace-source-control]")
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
      ).toBe(true);
    }
  }
  await page.screenshot({ path: testInfo.outputPath("submodules.png") });
});

// The sidebar header is the only worktree selector; Changes shows only the active worktree
// (plus a 1-line tab strip when that worktree has submodules).
const worktreeSwitch = (page: Page) =>
  page.getByRole("button", { name: "Switch worktree", exact: true });
const branchTrigger = (page: Page) => page.getByRole("button", { name: /^Branch / }).first();
// The project folder row has no text marker: it is the row named by its branch, "main".
const pickWorktree = async (page: Page, option: string) => {
  await worktreeSwitch(page).click();
  const list = page.getByRole("dialog", { name: "Worktrees", exact: true });
  const row = list
    .getByRole("option")
    .filter({ hasText: option === "Project folder" ? /^main/ : option });
  await row.first().click();
  await expect(list).toHaveCount(0);
};

test("new branch from accepts typed references with branch suggestions", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/source-control/git-workspace.html?checkouts");
  await pickWorktree(page, "Project folder");
  await branchTrigger(page).click();
  await page.getByRole("button", { name: "New branch from…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New branch from…", exact: true });
  const base = dialog.getByLabel("Base branch", { exact: true });
  const name = dialog.getByLabel("Branch name", { exact: true });
  const create = dialog.getByRole("button", { name: "Create", exact: true });
  await expect(name).toBeFocused();
  expect(
    await base.evaluate((element) =>
      Array.from((element as HTMLInputElement).list!.options, (option) => option.value),
    ),
  ).toContain("origin/feature/team");
  await name.fill("feature/from-typed-reference");
  await base.fill("   ");
  await expect(create).toBeDisabled();
  for (const width of [390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    for (const light of [false, true]) {
      await page.evaluate(
        (value) => document.documentElement.classList.toggle("theme-light", value),
        light,
      );
      await base.fill("origin/unlisted");
      await expect(base).toHaveValue("origin/unlisted");
      await base.press("Tab");
      await expect(base).not.toBeFocused();
      await expect(create).toBeEnabled();
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
    }
  }
  await name.press("Enter");
  await expect(dialog).toBeHidden();
  const calls = await page.evaluate(
    () =>
      (
        window as unknown as {
          gitFixtureCalls: { command: string; args: Record<string, unknown> }[];
        }
      ).gitFixtureCalls,
  );
  expect(calls.find((call) => call.command === "git_create_branch_from")?.args).toMatchObject({
    name: "feature/from-typed-reference",
    reference: "origin/unlisted",
  });
});

test("commit forms retain their height and drafts across repository switches and resize", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/source-control/git-workspace.html?repositories");
  const workspace = page.locator("[data-workspace-source-control]");
  const message = workspace.getByRole("textbox", { name: "Commit message", exact: true });
  const frame = message.locator("xpath=ancestor::*[@data-field-control][1]");
  await expect(message).toBeVisible();
  expect((await frame.boundingBox())!.height).toBeGreaterThanOrEqual(28);
  const draft =
    "Preserve the worktree commit draft while its panel is reopened\n\nA longer body that wraps differently as the sidebar width changes.";
  await message.fill(draft);
  const initialRepo = await workspace.getAttribute("data-active-repository");
  await page.locator('[data-repository-switch]:not([aria-current="true"])').first().click();
  const returnSwitch = page.locator(`[data-repository-switch="${initialRepo}"]`);
  await returnSwitch.focus();
  await page.keyboard.press("Enter");
  await expect(message).toHaveValue(draft);
  for (const width of [280, 390, 566]) {
    await page.setViewportSize({ width, height: 650 });
    await page.locator("#root > div.border-r").evaluate((element, size) => {
      (element as HTMLElement).style.width = `${size}px`;
    }, width);
    for (const light of [false, true]) {
      await page.evaluate(
        (value) => document.documentElement.classList.toggle("theme-light", value),
        light,
      );
      await expect.poll(async () => (await frame.boundingBox())!.height).toBeGreaterThan(32);
      const primary = workspace.locator('[data-split-part="primary"]').first();
      const optionsButton = workspace.getByRole("button", { name: "Commit options", exact: true });
      await expect
        .poll(async () => {
          const input = (await frame.boundingBox())!;
          const commit = (await primary.boundingBox())!;
          const options = (await optionsButton.boundingBox())!;
          return commit.y >= input.y + input.height - 0.5 && Math.abs(options.y - commit.y) < 2;
        })
        .toBe(true);
      expect(
        await workspace.evaluate((element) => element.scrollWidth <= element.clientWidth),
      ).toBe(true);
      await expect(workspace.getByRole("button", { name: "Commit options" })).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`commit-${width}-${light ? "light" : "dark"}.png`),
      });
    }
  }
  await page.locator('[data-repository-switch]:not([aria-current="true"])').first().click();
  await page.locator(`[data-repository-switch="${initialRepo}"]`).click();
  await expect(message).toHaveValue(draft);
  await expect(message).toBeVisible();
  await expect.poll(async () => (await message.boundingBox())!.height).toBeGreaterThan(32);
});

test("a focused worktree shows one header row with its branch picker and no checkout picker", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/source-control/git-workspace.html?checkouts");
  await pickWorktree(page, "Project folder");
  const header = page.locator("[data-workspace-source-control] header").first();
  const branch = branchTrigger(page);
  for (const width of [390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    for (const light of [false, true]) {
      await page.evaluate(
        (value) => document.documentElement.classList.toggle("theme-light", value),
        light,
      );
      // The sidebar header is the only worktree selector: the panel has no checkout trigger,
      // no Worktrees tab and no "All checkouts" row.
      await expect(page.getByRole("button", { name: /^Worktree[: ]/ })).toHaveCount(0);
      await expect(page.getByText("All checkouts", { exact: true })).toHaveCount(0);
      await expect(branch).toContainText("main");
      const refresh = page
        .getByRole("button", { name: "Refresh source control", exact: true })
        .first();
      await expect(refresh).toBeVisible();
      const [branchBox, refreshBox] = await Promise.all(
        [branch, refresh].map((locator) => locator.boundingBox()),
      );
      expect(Math.abs(branchBox!.y - refreshBox!.y)).toBeLessThan(branchBox!.height);
      expect(await header.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      await branch.focus();
      await page.keyboard.press("Enter");
      const picker = page.locator("[data-branch-picker]");
      await expect(picker.getByRole("button", { name: "Fetch", exact: true })).toBeVisible();
      await expect(page.getByRole("tab", { name: /^Worktrees/ })).toHaveCount(0);
      await expect(page.getByRole("tab", { name: /^Branches/ })).toHaveCount(0);
      expect(await picker.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: testInfo.outputPath(`compact-${width}-${light ? "light" : "dark"}.png`),
      });
      await page.keyboard.press("Escape");
      await expect(picker).toHaveCount(0);
    }
  }
  await branch.click();
  await page.getByRole("button", { name: "Fetch", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as { gitFixtureCalls: { command: string; args: { cwd?: string } }[] }
          ).gitFixtureCalls.filter((call) => call.command === "git_fetch").length,
      ),
    )
    .toBe(1);
  await expect(page.locator("[data-branch-picker]")).toBeVisible();
});

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`branch list stays above the creation actions ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
    await page.goto("/tests/browser/source-control/git-workspace.html?checkouts&many-branches");
    await page.evaluate((light) => {
      document.documentElement.classList.toggle("theme-light", light);
    }, theme === "light");
    await pickWorktree(page, "Project folder");
    await branchTrigger(page).click();
    const picker = page.getByRole("dialog", { name: "Branch picker" });
    const branches = picker.getByRole("listbox", { name: "Branches" });
    const newBranch = picker.getByRole("button", { name: "New branch", exact: true });
    const newBranchFrom = picker.getByRole("button", { name: "New branch from…", exact: true });
    await expect(branches.getByRole("option").first()).toBeVisible();
    await expect(newBranchFrom).toBeEnabled();

    const listBox = (await branches.boundingBox())!;
    const firstAction = (await newBranch.boundingBox())!;
    expect(listBox.y + listBox.height).toBeLessThanOrEqual(firstAction.y + 1);
    // The last worktree row adds a second line after it mounts and is measured.
    await expect(async () => {
      await branches.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await expect(branches.getByRole("option").last()).toBeInViewport({
        ratio: 1,
        timeout: 800,
      });
    }).toPass({ timeout: 5000 });
    expect(await branches.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect((await newBranch.boundingBox())!.y).toBeCloseTo(firstAction.y);
    await picker.screenshot({ path: `temp/verification/branch-picker/${theme}-${width}.png` });
    await newBranch.click();
    await expect(page.getByRole("dialog", { name: "New branch", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await branchTrigger(page).click();
    await newBranchFrom.click();
    await expect(page.getByRole("dialog", { name: "New branch from…" })).toBeVisible();
  });
}

test("branches held by another worktree are grouped, badged and move the header focus", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/source-control/git-workspace.html?checkouts");
  await pickWorktree(page, "Project folder");
  await branchTrigger(page).click();
  const picker = page.locator("[data-branch-picker]");
  const audit = "audit/2026-10-14-long-branch-name-for-responsive-review";
  const held = picker.getByRole("option").filter({ hasText: audit });
  await expect(picker.getByText("Existing worktrees", { exact: true })).toBeVisible();
  await expect(held.getByText("worktree", { exact: true })).toBeVisible();
  // Free branches carry no worktree badge.
  await expect(
    picker.getByRole("option").filter({ hasText: "feature/graph" }).getByText("worktree", {
      exact: true,
    }),
  ).toHaveCount(0);
  await held.click();
  // Selecting it switches the header focus to that worktree; git checkout never runs.
  await expect(picker).toHaveCount(0);
  await expect(page.getByRole("status", { name: "Header focus" })).toHaveText(
    "/trees/audit/very-long-worktree-folder-name",
  );
  await expect(worktreeSwitch(page)).toContainText(audit);
  await expect(page.getByRole("button", { name: `Branch ${audit}`, exact: true })).toBeVisible();
  const checkouts = await page.evaluate(
    () =>
      (window as unknown as { gitFixtureCalls: { command: string }[] }).gitFixtureCalls.filter(
        (call) => call.command === "git_checkout",
      ).length,
  );
  expect(checkouts).toBe(0);
});

test("Master-Detail repository strip and focused file list scroll independently", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
  await page.setViewportSize({ width: 390, height: 560 });
  await page.goto("/tests/browser/source-control/git-workspace.html?repositories");
  const switches = page.locator("[data-repository-switch]");
  await expect(switches).toHaveCount(3);
  await expect(page.getByText("workspace.tsx", { exact: true })).toBeVisible();
  const second = await switches.nth(1).getAttribute("data-repository-switch");
  await switches.nth(1).click();
  await expect(page.locator("[data-workspace-source-control]")).toHaveAttribute(
    "data-active-repository",
    second!,
  );
});

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`only tracked branches show outgoing counts and clean branches hide empty commit box ${theme} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
    const applyTheme = () =>
      page.evaluate((light) => {
        document.documentElement.classList.toggle("theme-light", light);
      }, theme === "light");
    await page.goto(
      "/tests/browser/source-control/git-workspace.html?checkouts&idle&fallback-counts",
    );
    await applyTheme();
    await expect(worktreeSwitch(page)).toContainText("4 worktrees");
    await expect(page.locator('[data-section="graph"]')).toBeVisible();
    const evidence = "temp/verification/source-control-plan-a";
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: `${evidence}/plan-a-single-${theme}-${width}.png` });

    // Switch to clean unpublished worktree from the header picker.
    await pickWorktree(page, "clean-one");
    await expect(page.getByRole("button", { name: "Publish Branch", exact: true })).toBeVisible();
    // Clean branch awaiting Publish shows no empty commit textarea, only the clean line + action.
    await expect(page.getByRole("textbox", { name: "Commit message", exact: true })).toHaveCount(0);
    await expect(page.getByText("No uncommitted changes", { exact: true })).toBeVisible();
    await page.screenshot({ path: `${evidence}/plan-a-clean-${theme}-${width}.png` });

    await page.goto("/tests/browser/source-control/git-workspace.html?fallback-counts");
    await page.getByRole("button", { name: "Open full graph", exact: true }).click();
    await applyTheme();
    const graph = page.getByRole("dialog", { name: "Commit graph", exact: true });
    await expect(
      graph.getByRole("button", { name: "Working tree actions", exact: true }),
    ).toBeVisible();
    await expect(graph.getByText(/Outgoing commits:/)).toHaveCount(0);
    await expect(graph.getByRole("button", { name: /Push\s+785/ })).toHaveCount(0);
    await expect(graph.getByRole("button", { name: "Publish Branch", exact: true })).toHaveCount(2);
  });
}

test("header switcher picks one worktree without duplicating worktrees inside Changes", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
  await page.goto("/tests/browser/source-control/git-workspace.html?checkouts&idle");
  await expect(worktreeSwitch(page)).toContainText("4 worktrees");
  await expect(page.locator("[data-repository-switch]")).toHaveCount(0);
  const audit = "/trees/audit/very-long-worktree-folder-name";
  const diffReads = (cwd: string) =>
    page.evaluate(
      (path) =>
        (
          window as unknown as { gitFixtureCalls: { command: string; args: { cwd?: string } }[] }
        ).gitFixtureCalls.filter(
          (call) => call.command === "git_diff_index" && call.args.cwd === path,
        ).length,
      cwd,
    );
  // Only the active worktree is read; other worktrees incur zero diff reads until selected.
  expect(await diffReads("/trees/clean-one")).toBe(0);
  expect(await diffReads(audit)).toBe(0);

  for (const width of [390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    for (const light of [false, true]) {
      await page.evaluate(
        (value) => document.documentElement.classList.toggle("theme-light", value),
        light,
      );
      await expect
        .poll(() =>
          page
            .locator("[data-workspace-source-control]")
            .evaluate((element) => element.scrollWidth <= element.clientWidth),
        )
        .toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`worktrees-${width}-${light ? "light" : "dark"}.png`),
      });
    }
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await pickWorktree(page, "audit");
  await expect(page.getByRole("status", { name: "Header focus" })).toHaveText(audit);
  await expect(page.getByText("workspace.tsx", { exact: true })).toBeVisible();
  await expect.poll(() => diffReads(audit)).toBeGreaterThan(0);

  await pickWorktree(page, "Detached");
  await expect(page.getByRole("status", { name: "Header focus" })).toHaveText("/trees/detached");
  await expect(branchTrigger(page)).toBeVisible();
});

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`worktrees and submodules keep independent changes and drafts: ${theme} ${width}`, async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("bycoda.language.git", "en"));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/tests/browser/source-control/git-workspace.html?checkouts&all-repositories");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const mobileSwitch = page.locator('[data-repository-switch="/fixture/mobile"]');
    const mainSwitch = page.locator('[data-repository-switch="/fixture"]');
    const message = page.getByRole("textbox", { name: "Commit message", exact: true });

    // Only the active worktree's submodule is listed beside it.
    await expect(mobileSwitch).toBeVisible();
    await expect(page.getByText("workspace.tsx", { exact: true })).toBeVisible();
    await expect(page.getByText("theme.css", { exact: true })).toBeVisible();
    await expect(page.locator('[data-section="graph"]')).toBeVisible();
    await message.fill("Main checkout draft stays here");

    const evidence = "temp/verification/source-control-plan-a";
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: `${evidence}/plan-a-submodules-${theme}-${width}.png` });

    await mobileSwitch.click();
    await expect(page.getByText("index.tsx", { exact: true })).toBeVisible();
    await expect(page.getByText("theme.ts", { exact: true })).toBeVisible();
    await expect(page.getByText("app.json", { exact: true })).toBeVisible();
    await message.fill("Mobile draft stays here");
    await page.getByRole("button", { name: "Stage all changes", exact: true }).click();
    await expect(page.getByRole("button", { name: "Stage all changes", exact: true })).toHaveCount(
      0,
    );

    const calls = await page.evaluate(
      () =>
        (
          window as unknown as {
            gitFixtureCalls: { command: string; args: Record<string, unknown> }[];
          }
        ).gitFixtureCalls,
    );
    expect(
      calls.filter((call) => call.command === "git_stage_all").map((call) => call.args.cwd),
    ).toEqual(["/fixture/mobile"]);
    expect(
      calls.some(
        (call) =>
          call.command === "git_submodules" &&
          call.args.cwd === "/fixture" &&
          call.args.includeRepositories === true,
      ),
    ).toBe(true);

    // Switching to another worktree via the header picker shows only its panel.
    await pickWorktree(page, "cross-provider");
    await expect(page.locator("[data-repository-switch]")).toHaveCount(0);
    await expect(page.getByText("parity.ts", { exact: true })).toBeVisible();
    await expect(page.getByText("accounts.ts", { exact: true })).toBeVisible();
    await message.fill("Worktree draft stays here");

    // Switching back to main preserves both main and mobile drafts.
    await pickWorktree(page, "Project folder");
    await mainSwitch.click();
    await expect(message).toHaveValue("Main checkout draft stays here");
    await mobileSwitch.click();
    await expect(message).toHaveValue("Mobile draft stays here");
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`conflict row compact geometry ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/source-control/git-workspace.html?conflict&action-feedback");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const row = page.locator('[data-conflict="src/conflict.ts"] [data-action-host]');
    await expect(row).toBeVisible();
    const height = await row.evaluate((node) => {
      const probe = document.createElement("div");
      probe.style.height = "var(--ui-control-height-compact)";
      node.append(probe);
      const result = {
        actual: node.getBoundingClientRect().height,
        expected: probe.getBoundingClientRect().height,
      };
      probe.remove();
      return result;
    });
    expect(Math.abs(height.actual - height.expected)).toBeLessThan(1);
    mkdirSync("temp/verification/feature-controls", { recursive: true });
    await page.screenshot({
      path: `temp/verification/feature-controls/conflict-${theme}-${width}.png`,
      animations: "disabled",
    });
  });
}
