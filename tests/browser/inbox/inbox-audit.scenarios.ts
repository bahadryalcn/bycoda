import { expect, test } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";

const providers = ["github", "jira", "gitlab", "azuredevops", "linear"];

test.describe("Inbox audit", () => {
  test("GitHub PR reply keeps its Markdown payload and draft when posting fails", async ({
    page,
  }) => {
    await page.goto("/tests/browser/inbox/jira-board.html?auditProvider=github&auditKind=pr");
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    const form = page.locator("form");
    const editor = form.getByRole("textbox", { name: "Comment", exact: true });
    await expect(editor).toBeFocused();
    await editor.fill("**Reply draft**");
    await expect(editor).toHaveText("Reply draft");
    await form.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(form.getByText("Could not post the comment.")).toBeVisible();
    await expect(editor).toHaveText("Reply draft");
    // GitHub pull request comments are written through the Host's pull request service.
    const writes = await page.evaluate(() =>
      (
        window as unknown as {
          jiraFixtureCalls: { command: string; args: Record<string, unknown> }[];
        }
      ).jiraFixtureCalls.filter(
        ({ command, args }) =>
          command === "remote_request" && args.method === "pullRequests.comment",
      ),
    );
    expect(writes).toEqual([
      expect.objectContaining({
        args: expect.objectContaining({
          params: expect.objectContaining({ body: "**Reply draft**", threadId: "audit-comment" }),
        }),
      }),
    ]);
  });

  // Neither theme nor width changes what this asserts, so it runs once.
  for (const theme of ["light"]) {
    test(`GitHub skips a missing checkout in ${theme}`, async ({ page }) => {
      await page.clock.setFixedTime(new Date("2026-11-14T12:00:00Z"));
      await page.addInitScript(() => {
        localStorage.setItem(
          "bycoda.inboxFilters",
          JSON.stringify({ githubProjectsCustomized: true }),
        );
      });
      await page.goto(
        `/tests/browser/inbox/jira-board.html?auditProvider=github&auditScreen=githubCollection&missingCheckout&theme=${theme}`,
      );
      await expect
        .poll(() =>
          page.evaluate(() => {
            const { jiraFixtureCalls } = window as unknown as {
              jiraFixtureCalls: { command: string; args: Record<string, unknown> }[];
            };
            return jiraFixtureCalls
              .filter(({ command }) => command.startsWith("git_github_"))
              .map(({ command, args }) => ({ command, cwd: args.cwd }));
          }),
        )
        .toEqual(
          expect.arrayContaining([
            { command: "git_github_repositories", cwd: "G:/fixture/tradings" },
            { command: "git_github_work_items", cwd: "G:/fixture/payment-service" },
          ]),
        );
      await expect(
        page.getByRole("button", { name: /issue #42: Keep payment form drafts/ }),
      ).toBeVisible();
      await expect(page.getByText("Could not load.", { exact: true })).toHaveCount(0);
      await expect(page.getByText("Partial", { exact: true })).toHaveCount(0);
      await page.screenshot({
        path: `temp/verification/inbox-missing-checkout/${theme}.png`,
        animations: "disabled",
      });
    });
  }

  // Neither theme nor width changes what this asserts, so it runs once.
  for (const { theme, width } of [{ theme: "light", width: 1280 }])
    test(`GitHub filter count is visible ${theme} ${width}`, async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem("bycoda.inboxFilters", JSON.stringify({ assignedToMe: true }));
      });
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/inbox/jira-board.html?auditProvider=github&auditScreen=githubCollection&theme=${theme}`,
      );
      const filter = page.getByRole("button", {
        name: "Filter inbox (1)",
        exact: true,
      });
      await expect(filter.locator("[data-count-badge]")).toHaveText("1");
      await page.screenshot({
        path: `${process.env.BYCODA_BADGE_CAPTURE_DIR ?? "temp/verification/inbox-filter-count"}/${process.env.BYCODA_BADGE_CAPTURE_PHASE ?? "after"}-inbox-${theme}-${width}.png`,
      });
    });

  for (const theme of ["dark", "light"] as const)
    test(`GitHub empty list keeps search and filter controls reachable in ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/inbox/jira-board.html?auditProvider=github&auditScreen=githubCollection&auditState=empty&theme=${theme}`,
      );
      await expect(page.getByText("All clear", { exact: true })).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Filter loaded items" })).toBeVisible();
      const jump = page
        .locator(".inbox-collection-toolbar")
        .getByRole("button", { name: "Quick jump" });
      await expect(jump).toContainText("Quick jump");
      await expect(page.getByText("Loaded items", { exact: true })).toHaveCount(0);
      await jump.click();
      await expect(page.getByRole("dialog", { name: "Quick jump" })).toBeVisible();
      await page.keyboard.press("Escape");
      const filterTriggers = page.getByRole("button", { name: "Filter inbox", exact: true });
      await expect(filterTriggers).toHaveCount(2);
      await filterTriggers.first().click();
      const dialog = page.getByRole("dialog", { name: "Filter inbox", exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText("Local repositories", { exact: true })).toBeVisible();
      await page.screenshot({
        path: `temp/verification/inbox-github-empty-filters/empty-${theme}-1280.png`,
        animations: "disabled",
      });
    });

  for (const theme of ["dark", "light"] as const)
    test(`GitHub PR summary and merge menu stay clean and structured in ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/inbox/jira-board.html?auditProvider=github&auditKind=pr&auditPrPolish&theme=${theme}`,
      );
      await expect(page.getByText("No checks reported", { exact: true })).toBeVisible();
      await expect(page.getByText("No checks ran", { exact: true })).toHaveCount(0);
      await expect(page.locator("[data-inbox-comment-editor] [data-variant='card']")).toBeVisible();
      await expect(page.locator("[data-pr-review-open]")).toBeVisible();
      await page.screenshot({
        path: `temp/verification/inbox-pr-detail-polish/pr-summary-${theme}-1280.png`,
        animations: "disabled",
      });

      await page.getByRole("button", { name: "Pull request actions", exact: true }).click();
      const menu = page.getByRole("menu", { name: "Pull request actions", exact: true });
      await expect(menu).toBeVisible();
      await expect(menu.locator('[role="separator"]')).toHaveCount(2);
      const items = menu.locator('[role^="menuitem"]');
      const count = await items.count();
      expect(count).toBeGreaterThanOrEqual(6);
      for (let i = 0; i < count; i += 1) {
        await expect(items.nth(i).locator("svg").first()).toBeVisible();
      }
      await page.screenshot({
        path: `temp/verification/inbox-pr-detail-polish/pr-merge-menu-${theme}-1280.png`,
        animations: "disabled",
      });
    });

  for (const { theme, width } of themeByWidth([800, 1280]))
    test(`GitHub PR review opens from the header on every tab ${theme} ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/inbox/jira-board.html?auditProvider=github&auditScreen=githubCollection&auditPrPolish&auditCancelledRun&theme=${theme}`,
      );
      await page.getByRole("button", { name: "GitHub: Pull requests", exact: true }).click();
      const output = `temp/verification/inbox-pr-review-ux/${theme}-${width}`;
      // A cancelled run is not a failure, in the pill or in the list.
      await expect(page.locator("[data-pr-checks-pill]")).toHaveText("1 cancelled");
      await expect(page.getByRole("heading", { name: "1 check cancelled" })).toBeVisible();
      await page.mouse.move(550, 20);
      await page.screenshot({ path: `${output}-summary.png`, animations: "disabled" });
      const comments = page.locator("[data-pr-comments]");
      await comments.scrollIntoViewIfNeeded();
      await page
        .locator("[data-inbox-detail-scroll]")
        .evaluate((node) => node.scrollTo(0, node.scrollHeight));
      await page.screenshot({ path: `${output}-comments.png`, animations: "disabled" });

      const open = page.locator("[data-pr-review-open]");
      for (const tab of ["Timeline", "Code"]) {
        await page.getByRole("tab", { name: tab, exact: true }).click();
        await expect(open).toBeInViewport();
      }
      await open.click();
      const form = page.getByRole("dialog", { name: "Review changes", exact: true });
      await expect(form.getByRole("textbox")).toBeFocused();
      await page.screenshot({ path: `${output}-review.png`, animations: "disabled" });
      await form.getByRole("button", { name: "Approve", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "Approve this pull request?" })).toBeVisible();
      await page.screenshot({ path: `${output}-confirm.png`, animations: "disabled" });
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(form).toBeVisible();
    });

  for (const { theme, width } of themeByWidth([800, 1280]))
    test(`GitHub split lists ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(
        `/tests/browser/inbox/jira-board.html?auditProvider=github&auditScreen=githubCollection&theme=${theme}`,
      );
      const issues = page.getByRole("button", { name: "GitHub: Issues", exact: true });
      const pulls = page.getByRole("button", { name: "GitHub: Pull requests", exact: true });
      const issueRow = page.getByRole("button", { name: /issue #42: Keep payment form drafts/ });
      const prRow = page.getByRole("button", {
        name: /pull request #58: Preserve payment drafts/,
      });
      const detail = page.locator(".inbox-detail-pane");
      const output = `temp/verification/github-inbox-layout/${theme}-${width}`;

      await expect(issues).toBeVisible();
      await expect(issueRow).toBeVisible();
      await expect(prRow).toHaveCount(0);
      await expect(detail.getByRole("heading", { name: "Payment validation" })).toBeVisible();
      await page.screenshot({ path: `${output}-issues.png`, animations: "disabled" });

      await expect(pulls).toBeVisible();
      await pulls.click();
      await expect(pulls).toHaveAttribute("aria-pressed", "true");
      await expect(prRow).toBeVisible();
      await expect(issueRow).toHaveCount(0);
      const layout = page.getByRole("button", { name: "List view", exact: true });
      await layout.click();
      const view = page.getByRole("menu", { name: "List view", exact: true });
      await expect(view.getByRole("menuitemradio")).toHaveCount(4);
      await page.screenshot({ path: `${output}-view-menu.png`, animations: "disabled" });
      await page.getByRole("menuitemradio", { name: "Comfortable", exact: true }).click();
      const rowLabel = page
        .getByRole("list", { name: "Pull requests", exact: true })
        .getByRole("list", { name: "Labels", exact: true })
        .first()
        .getByText("payment-validation", { exact: true });
      await expect(rowLabel).toBeVisible();
      await expect(detail.getByRole("tab", { name: "Code", exact: true })).toBeVisible();
      await page.mouse.move(550, 20);
      await page.screenshot({ path: `${output}-pull-requests.png`, animations: "disabled" });

      await layout.click();
      await page.getByRole("menuitemcheckbox", { name: "Side by side", exact: true }).click();
      await expect(detail).toBeHidden();
      await expect(prRow).toBeVisible();
      await page.mouse.move(550, 20);
      await page.screenshot({ path: `${output}-full-list.png`, animations: "disabled" });
      const back = page.getByRole("button", { name: "Back", exact: true });
      await prRow.click();
      await expect(detail).toBeVisible();
      await expect(pulls).toBeHidden();
      await back.click();
      await expect(prRow).toHaveAttribute("aria-current", "true");
      await layout.click();
      await page.getByRole("menuitemcheckbox", { name: "Side by side", exact: true }).click();
      await expect(detail).toBeVisible();

      if (width === 800) {
        await page.setViewportSize({ width: 640, height: 800 });
        await prRow.click();
        await expect(pulls).toBeHidden();
        await back.click();
        await expect(pulls).toBeVisible();
        await expect(prRow).toHaveAttribute("aria-current", "true");
      }
    });

  test("pending provider keeps loading while another provider has items", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("bycoda.experimental.inbox-gitlab.v1", "true");
      localStorage.setItem("bycoda.experimental.inbox-linear.v1", "true");
    });
    await page.goto("/tests/browser/inbox/jira-board.html?inbox&pendingProvider=gitlab");
    await expect
      .poll(async () =>
        page.evaluate(() =>
          (window as unknown as { jiraFixtureCalls: { command: string }[] }).jiraFixtureCalls.some(
            ({ command }) => command === "gitlab_list_todos",
          ),
        ),
      )
      .toBe(true);
    await expect(page.getByText("No items to show.", { exact: true })).toHaveCount(0);
    await expect(
      page.getByText("No loaded items match these filters.", { exact: true }),
    ).toHaveCount(0);
    await page.evaluate(() =>
      (window as unknown as { inboxFixtureFinishPending: () => void }).inboxFixtureFinishPending(),
    );
    await expect(
      page.getByText("No loaded items match these filters.", { exact: true }),
    ).toBeVisible();
  });

  for (const provider of ["gitlab", "azuredevops"]) {
    test(`${provider} empty account-wide attention needs no project`, async ({ page }) => {
      await page.addInitScript(
        (id) => localStorage.setItem(`bycoda.experimental.inbox-${id}.v1`, "true"),
        provider,
      );
      await page.goto(`/tests/browser/inbox/jira-board.html?inbox&accountEmpty=${provider}`);
      await expect(
        page.getByText("No loaded items match these filters.", { exact: true }),
      ).toBeVisible();
      await expect(page.getByText(/Add a project to/)).toHaveCount(0);
      const filters = page.getByRole("button", { name: /Filter/ }).first();
      await expect(filters).toHaveAttribute("aria-haspopup", "dialog");
      await filters.click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(filters).toBeFocused();
    });
  }

  for (const { theme, width } of themeByWidth([800, 1280])) {
    test(`scope and connection menu ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(
        "/tests/browser/inbox/jira-board.html?auditProvider=github&auditScreen=scope",
      );
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await page.getByRole("checkbox", { name: /Merchant portal/ }).check();
      expect(
        await page.evaluate(() =>
          (window as unknown as { inboxAuditSelectedIds: () => string[] }).inboxAuditSelectedIds(),
        ),
      ).toEqual(["one", "unavailable-project", "two"]);
      await page.getByRole("textbox", { name: "Search projects" }).fill("Payment");
      await page.getByRole("checkbox", { name: "Select all shown", exact: true }).uncheck();
      expect(
        await page.evaluate(() =>
          (window as unknown as { inboxAuditSelectedIds: () => string[] }).inboxAuditSelectedIds(),
        ),
      ).toEqual(["unavailable-project", "two"]);
      await page.getByRole("textbox", { name: "Search projects" }).fill("");
      await page.screenshot({
        path: `temp/verification/inbox-complete-audit/scope-${theme}-${width}.png`,
        fullPage: true,
      });
      await page.getByRole("button", { name: "Connect an inbox source", exact: true }).click();
      await expect(page.getByRole("menuitem", { name: "GitLab", exact: true })).toBeVisible();
      await page.screenshot({
        path: `temp/verification/inbox-complete-audit/connections-${theme}-${width}.png`,
        fullPage: true,
      });
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
    });

    test(`attachment retry and keyboard ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(
        "/tests/browser/inbox/jira-board.html?auditProvider=github&auditScreen=media",
      );
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await page.getByRole("button", { name: "Audit image", exact: true }).click();
      await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
      await page.screenshot({
        path: `temp/verification/inbox-complete-audit/media-error-${theme}-${width}.png`,
        fullPage: true,
      });
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(
        page.getByRole("img", { name: "Audit image", exact: true }).last(),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.getByRole("button", { name: "Audit file", exact: true }).click();
      await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Open in browser", exact: true }),
      ).toBeVisible();
      await page.screenshot({
        path: `temp/verification/inbox-complete-audit/media-file-${theme}-${width}.png`,
        fullPage: true,
      });
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.getByRole("button", { name: "Audit PDF", exact: true }).click();
      const pdfDialog = page.getByRole("dialog", { name: "Audit PDF", exact: true });
      await expect(pdfDialog).toBeVisible();
      await expect(pdfDialog.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
      await expect(pdfDialog.getByText("Couldn’t read this PDF", { exact: true })).toBeVisible();
      await page.screenshot({
        path: `temp/verification/inbox-complete-audit/media-pdf-${theme}-${width}.png`,
        fullPage: true,
      });
    });

    for (const provider of providers) {
      test(`${provider} issue and comment ${theme} ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`/tests/browser/inbox/jira-board.html?auditProvider=${provider}`);
        await page.evaluate(
          (light) => document.documentElement.classList.toggle("theme-light", light),
          theme === "light",
        );
        await expect(page.getByRole("heading", { name: /Keep payment form drafts/ })).toBeVisible();
        await page.screenshot({
          path: `temp/verification/inbox-complete-audit/${provider}-issue-summary-${theme}-${width}.png`,
          fullPage: true,
        });
        const form = page.locator("form");
        const source = form.getByRole("textbox", { name: "Comment", exact: true });
        await expect(source).toHaveCSS("font-family", /sans-serif/);
        await expect(source.locator(".cm-placeholder")).toHaveCSS("font-family", /sans-serif/);
        if (provider === "github") {
          const mode = form.getByRole("button", { name: "Markdown", exact: true });
          await expect(mode).toHaveAttribute("aria-pressed", "false");
          await source.fill("Preserve this draft");
          await source.press("ControlOrMeta+a");
          await form.getByRole("button", { name: "Bold", exact: true }).click();
          await expect(source).toHaveText("Preserve this draft");
          await expect(source.locator('[data-draft-markdown="strong"]')).toBeVisible();
          await source.press("End");
          await page.keyboard.insertText(
            "\n\n- A list item\n- [A link](https://example.com) and `code`",
          );
          await expect(source).toContainText("• A list item");
          await expect(source.locator('[data-draft-markdown="link"]')).toHaveText("A link");
          await expect(source.locator('[data-draft-markdown="code"]')).toHaveText("code");
          await expect(source.locator('[data-draft-markdown="code"]')).toHaveCSS(
            "font-family",
            /monospace/,
          );
          await form.scrollIntoViewIfNeeded();
          await form.screenshot({
            path: `temp/verification/inbox-github-comment/formatted-${theme}-${width}.png`,
          });
          await mode.click();
          await expect(mode).toHaveAttribute("aria-pressed", "true");
          await expect(source).toHaveCSS("font-family", /monospace/);
          await expect(source).toContainText("**Preserve this draft**");
          await expect(source).toContainText("[A link](https://example.com) and `code`");
          await form.screenshot({
            path: `temp/verification/inbox-github-comment/markdown-${theme}-${width}.png`,
          });
          await mode.click();
          await expect(source).toBeFocused();
          await expect(source).toContainText("Preserve this draft");
          await expect(source).not.toContainText("**");
          await expect(source).toHaveCSS("font-family", /sans-serif/);
          await source.press("ControlOrMeta+z");
          await expect(source).toHaveText("Preserve this draft");
          await expect(source.locator('[data-draft-markdown="strong"]')).toBeVisible();
          return;
        }
        await source.fill("**Preserve this draft**\n\n- Verify preview\n- Keep the original text");
        // One writing surface by default; the preview is one toggle away once there is text.
        const toggle = form.getByRole("button", { name: "Preview", exact: true });
        const preview = form.getByRole("region", { name: "Preview", exact: true });
        await expect(preview).toHaveCount(0);
        await expect(toggle).toHaveAttribute("aria-pressed", "false");
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-pressed", "true");
        await expect(preview.getByText("Preserve this draft", { exact: true })).toBeVisible();
        await expect(preview.locator("li")).toHaveCount(2);
        await form.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: `temp/verification/inbox-complete-audit/${provider}-issue-split-${theme}-${width}.png`,
          fullPage: true,
        });
        await expect(source).toBeHidden();
        await toggle.click();
        await expect(preview).toHaveCount(0);
        await expect(source).toBeVisible();
        // Every provider shares the Markdown editor, a contenteditable rather than a textarea,
        // so the draft is read back from its text, not from an input value.
        await expect(source).toContainText("**Preserve this draft**");
        await expect(source).toContainText("Keep the original text");
        const writes = await page.evaluate(() =>
          (
            window as unknown as { jiraFixtureCalls: { command: string }[] }
          ).jiraFixtureCalls.filter(({ command }) => /(?:_comment|_pr_action)$/.test(command)),
        );
        expect(writes).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
      });
    }

    for (const provider of ["github", "gitlab", "azuredevops"]) {
      test(`${provider} pull request tabs ${theme} ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(
          `/tests/browser/inbox/jira-board.html?auditProvider=${provider}&auditKind=pr`,
        );
        await page.evaluate(
          (light) => document.documentElement.classList.toggle("theme-light", light),
          theme === "light",
        );
        await expect(page.getByRole("heading", { name: /Keep payment form drafts/ })).toBeVisible();
        // GitHub pull requests read through the Host show their checks in Summary.
        const tabs =
          provider === "github"
            ? ["Summary", "Guide", "Timeline", "Code"]
            : ["Summary", "Code", "Checks"];
        for (const tab of tabs) {
          await page.getByRole("tab", { name: new RegExp(`^${tab}`) }).click();
          if (tab === "Code") await expect(page.locator("[data-inbox-code]")).toBeVisible();
          if (tab === "Checks" || (provider === "github" && tab === "Summary"))
            await expect(page.getByText("Unit tests", { exact: true })).toBeVisible();
          await page.screenshot({
            path: `temp/verification/inbox-complete-audit/${provider}-pr-${tab.toLowerCase()}-${theme}-${width}.png`,
            fullPage: true,
          });
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
        }
      });
    }
  }

  for (const state of ["empty", "error", "loading"]) {
    test(`issue ${state} state`, async ({ page }) => {
      await page.goto(
        `/tests/browser/inbox/jira-board.html?auditProvider=github&auditState=${state}`,
      );
      await expect(page.getByRole("heading", { name: /Keep payment form drafts/ })).toBeVisible();
      if (state === "error") {
        const failure = page.getByRole("alert").filter({ hasText: "Could not load this item." });
        await expect(failure).toBeVisible();
        await expect(failure.getByRole("button", { name: "Try again" })).toBeVisible();
        await expect(failure).toContainText("Offline fixture: access temporarily unavailable");
      }
      if (state === "empty")
        await expect(page.getByText("No description", { exact: true })).toBeVisible();
      if (state === "loading")
        await expect(page.getByRole("status", { name: /Loading/ })).toBeVisible();
      await page.screenshot({
        path: `temp/verification/inbox-complete-audit/github-issue-${state}.png`,
        fullPage: true,
      });
    });
  }

  test("Turkish connection labels use the real catalog and provider word order", async ({
    page,
  }) => {
    await page.goto(
      "/tests/browser/inbox/jira-board.html?auditProvider=github&auditScreen=scope&lang=tr",
    );
    await page.getByRole("button", { name: "Connect an inbox source", exact: true }).click();
    // The menu is named by the translated action and lists the providers by name.
    const menu = page.getByRole("menu", { name: "Gelen kutusu kaynağı bağla", exact: true });
    await expect(menu.getByRole("menuitem", { name: "GitLab", exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Jira", exact: true })).toBeVisible();
    await page.screenshot({
      path: "temp/verification/inbox-complete-audit/connections-tr.png",
      fullPage: true,
    });
  });
});
