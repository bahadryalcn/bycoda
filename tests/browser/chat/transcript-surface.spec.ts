import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { scrollToAsReader } from "../support/readerScroll";
import { themeByWidth } from "../support/uiLayoutAssertions";

// k12 §6.2: the reading surface on the transcript scenario fixture. Selectors follow the k12 §5.1
// contract ([data-transcript-reply], [data-transcript-actions-row], html[data-transcript-surface]).
// Colors are resolved through a canvas pixel, so color-mix() and oklab() values compare exactly.

const base = "/tests/browser/chat/transcript-scenario.html";
const TRANSPARENT = "rgba(0, 0, 0, 0)";

test("reply spacing reaches paragraphs and lists but skips code", async ({ page }) => {
  await open(page, { scene: "inline-code" });
  const reply = page.locator("[data-transcript-reply] .agent-markdown").last();
  const paragraph = reply.locator("p").first();
  const item = reply.locator("li").first();
  await expect(item).toBeVisible();
  const leading = (target: Locator) =>
    target.evaluate((node) => parseFloat(getComputedStyle(node).lineHeight));
  const original = await leading(item);
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--reply-tracking", "0.08em");
    document.documentElement.style.setProperty("--reply-line-gap", "4px");
  });
  for (const element of [paragraph, item]) {
    expect(await leading(element)).toBe(original + 4);
    const tracking = await element.evaluate((node) =>
      parseFloat(getComputedStyle(node).letterSpacing),
    );
    expect(tracking).toBeGreaterThan(0);
  }
  await expect(item.locator("code").first()).toHaveCSS("letter-spacing", "normal");
});

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`messages scroll behind the floating jump button and composer at ${width}px ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 640 });
    await open(page, { theme, streaming: "1", queue: "0", bg: "none" });
    const scroller = page.locator(".agent-transcript");
    const jump = page.locator("[data-jump-to-bottom]");
    const box = page.locator("[data-session-composer] [data-composer-box]");
    await expect(box).toBeVisible();
    await scroller.hover();
    await page.mouse.wheel(0, -360);
    await expect(jump).toBeVisible();
    const row = page.locator(".session-jump-to-bottom");
    await expect(row).toHaveCSS("pointer-events", "none");
    await expect(jump).toHaveCSS("pointer-events", "auto");
    await expect(jump).toHaveCSS("backdrop-filter", /blur\(/);
    await expect(box).toHaveCSS("backdrop-filter", /blur\(/);
    const bottom = await scroller.evaluate((node) => node.getBoundingClientRect().bottom);
    const transcriptWidth = await page
      .locator("[data-transcript-content]")
      .evaluate((node) => node.getBoundingClientRect().width);
    const dockedWidth = await page
      .locator('[data-session-composer="docked"]')
      .evaluate((node) => node.getBoundingClientRect().width);
    const jumpRowWidth = await row.evaluate((node) => node.getBoundingClientRect().width);
    // On a narrow pane a classic scrollbar (WebKit here) takes its width from the transcript only.
    const scrollbar = await scroller.evaluate(
      (node) => (node as HTMLElement).offsetWidth - node.clientWidth,
    );
    expect(Math.abs(dockedWidth - transcriptWidth)).toBeLessThanOrEqual(scrollbar + 1);
    expect(Math.abs(jumpRowWidth - dockedWidth)).toBeLessThanOrEqual(1);
    const composer = (await box.boundingBox())!;
    expect(bottom).toBeGreaterThanOrEqual(composer.y + composer.height - 1);
    const button = (await jump.boundingBox())!;
    expect(button.y + button.height).toBeLessThanOrEqual(composer.y);
    await page.screenshot({ path: `temp/verification/jump-glass/${theme}-${width}.png` });
    await jump.click();
    await expect(jump).toBeHidden();
    await expect
      .poll(() => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
      .toBeLessThanOrEqual(1);
  });
}
type Rgba = { r: number; g: number; b: number; a: number };

const open = async (page: Page, query: Record<string, string> = {}, expandWork = true) => {
  // The files scene serves POSIX `/fixture` paths; on a Windows runner the app would rightly treat
  // them as another system's paths and show links instead of inline media.
  if (query.scene === "files")
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "platform", { get: () => "Linux x86_64" }),
    );
  // The question dock floats over the reply and would cover rows and pixels under measurement.
  await page.goto(`${base}?${new URLSearchParams({ question: "0", ...query })}`);
  await expect(page.locator("[data-transcript-turn]").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  // A settled turn folds its work behind one line and flattens its steps directly inside;
  // open that fold so the row states under test are visible.
  if (expandWork && query.scene === "interleaved" && query.streaming !== "1") {
    const fold = interleavedTurn(page).locator(".transcript-fold-line summary");
    await scrollToAsReader(page, fold);
    await fold.click();
    await expect(
      interleavedTurn(page).locator(".transcript-fold-line details[open]"),
    ).toBeVisible();
    await expect(
      interleavedTurn(page).getByText("bun run check", { exact: true }).first(),
    ).toBeVisible();
    // The last click leaves the pointer on a row; its hover fill is not part of the resting state.
    await page.mouse.move(0, 0);
  }
};
const interleavedTurn = (page: Page) =>
  page.locator("[data-transcript-turn]").filter({ hasText: "Fix the flicker" });
const interleavedReply = (page: Page) =>
  interleavedTurn(page).locator("[data-transcript-reply]").first();

const inlineCodeContexts = [
  ["p", "pnpm test"],
  ['[data-streamdown="strong"]', "pnpm audit"],
  ['[data-streamdown="strong"]', "pnpm audit --prod"],
  ["em", "pnpm lint"],
  ["h3", "pnpm build"],
  ["li", "pnpm run"],
  ["a", "pnpm link"],
  ["blockquote p", "pnpm why"],
  ["td", "pnpm list"],
] as const;

{
  for (const { theme, width } of themeByWidth([1280, 800])) {
    test(`inline code follows its surrounding text (${theme}, ${width}px)`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height: 1100 });
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
      await open(page, { scene: "inline-code", theme });
      const turn = page.locator("[data-transcript-turn]");
      await turn.getByRole("button", { name: "Show full long text", exact: true }).click();
      await page.mouse.move(0, 0);
      const markdown = turn.locator(".agent-markdown");
      await expect(markdown).toHaveCount(2);
      const evidence = process.env.BYCODA_INLINE_CODE_EVIDENCE;
      if (evidence && info.project.name === "chromium") {
        await turn.screenshot({ path: `${evidence}-${theme}-${width}.png` });
      }

      for (const message of await markdown.all()) {
        for (const [selector, value] of inlineCodeContexts) {
          const context = message.locator(selector).filter({ hasText: value });
          const code = context.locator("code").filter({ hasText: new RegExp(`^${value}$`) });
          await expect(code).toHaveText(value);
          const presentation = await code.evaluate((element, surroundingSelector) => {
            const style = getComputedStyle(element);
            const surrounding = getComputedStyle(element.closest(surroundingSelector)!);
            return {
              fontStyle: style.fontStyle,
              fontSize: style.fontSize,
              surroundingSize: surrounding.fontSize,
              fontWeight: style.fontWeight,
              surroundingWeight: surrounding.fontWeight,
              start: parseFloat(style.paddingInlineStart) + parseFloat(style.marginInlineStart),
              end: parseFloat(style.paddingInlineEnd) + parseFloat(style.marginInlineEnd),
            };
          }, selector);
          expect.soft(presentation.fontStyle, value).toBe("normal");
          expect.soft(presentation.fontSize, value).toBe(presentation.surroundingSize);
          expect.soft(presentation.fontWeight, value).toBe(presentation.surroundingWeight);
          expect.soft(presentation.start, value).toBeGreaterThan(0);
          expect.soft(presentation.end, value).toBeGreaterThan(0);
        }
      }
    });
  }

  // Starts in dark so the 1280 px run is the dark one: it alone captures the hover card.
  for (const { theme, width } of themeByWidth([1280, 800], "dark")) {
    test(`work-item links open in editor tabs beside chat (${theme}, ${width}px)`, async ({
      page,
    }, info) => {
      page.setDefaultTimeout(8000);
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
      await open(page, { scene: "work-items", theme });
      const github = page.getByRole("link", { name: /GitHub, Open issue #1463/ });
      const jira = page.getByRole("link", { name: "Jira DESK-211 workspace task" });
      const editor = page.locator("[data-fixture-editor]");
      const document = (provider: string) =>
        editor.locator(`[data-chat-work-item-document="${provider}"]:visible`);
      const githubTab = editor.getByRole("tab", { name: "GitHub · #1463" });
      const jiraTab = editor.getByRole("tab", { name: "Jira · DESK-211" });
      const capture = async (provider: string) => {
        if (info.project.name === "chromium") {
          await page.screenshot({
            path: resolve(`temp/verification/chat-work-items/${provider}-${theme}-${width}.png`),
            animations: "disabled",
          });
        }
      };

      await expect(github).toContainText("GitHub Issue #1463");
      await expect(jira).toBeVisible();
      await github.hover();
      const hoverCard = page.locator("[data-hover-card]");
      await expect(
        hoverCard.getByText("Keep project history visible while reviewing a task"),
      ).toBeVisible();
      if (theme === "dark" && width === 1280) await capture("github-hover");
      await hoverCard.getByRole("button", { name: "Show details", exact: true }).click();
      await expect(githubTab).toHaveAttribute("aria-selected", "true");
      await expect(document("github").getByText("project history", { exact: true })).toBeVisible();
      await expect(page.locator("[data-linked-work-item-panel]")).toHaveCount(0);
      const conversationBox = await page.locator("[data-fixture-conversation]").boundingBox();
      const editorBox = await editor.boundingBox();
      expect(conversationBox!.x + conversationBox!.width).toBeLessThanOrEqual(editorBox!.x);
      await expect(page.getByText("Can you check", { exact: false })).toBeVisible();
      await expect(page.locator("html")).not.toHaveAttribute("data-fixture-opened-url", /./);
      await capture("github");
      await document("github").getByRole("button", { name: "Open on GitHub" }).click();
      await expect(page.locator("html")).toHaveAttribute(
        "data-fixture-opened-url",
        "https://github.com/acme/studio/issues/1463#issuecomment-74",
      );

      await jira.press("Enter");
      await expect(jiraTab).toHaveAttribute("aria-selected", "true");
      await expect(githubTab).toHaveAttribute("aria-selected", "false");
      await expect(document("jira").getByText("workspace details", { exact: true })).toBeVisible();
      await capture("jira");
      await jiraTab.press("Delete");
      await expect(jiraTab).toHaveCount(0);
      await expect(githubTab).toHaveAttribute("aria-selected", "true");

      await page.getByRole("button", { name: /Jira, DESK-211/ }).click();
      await expect(document("jira").getByText("workspace details", { exact: true })).toBeVisible();
      await jiraTab.press("Delete");
      await page.getByRole("link", { name: /Another Jira site/ }).click();
      await expect(
        document("jira").getByText("Could not load this item.", { exact: true }),
      ).toBeVisible();
      await document("jira").getByRole("button", { name: "Open in browser" }).click();
      await expect(page.locator("html")).toHaveAttribute(
        "data-fixture-opened-url",
        "https://other.atlassian.net/browse/DESK-211",
      );
      await expect(page.locator("html")).not.toHaveAttribute("data-fixture-mail-read", /./);
      await page.getByRole("link", { name: "Email", exact: true }).click();
      await expect(editor.getByRole("tab", { name: "Email", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(editor.getByText("The review checklist is ready for tomorrow.")).toBeVisible();
      await expect(editor.getByRole("button", { name: "Copy link", exact: true })).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-fixture-mail-read", "42");
      await capture("email");

      await page.getByRole("link", { name: "Slack", exact: true }).click();
      await expect(editor.getByRole("tab", { name: "Slack", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(editor.getByRole("heading", { name: "Slack", exact: true })).toBeVisible();
      await capture("slack");
      await editor.getByRole("button", { name: "Open in browser", exact: true }).click();
      await expect(page.locator("html")).toHaveAttribute(
        "data-fixture-opened-url",
        "https://studio.slack.com/archives/C12345678/p1732930200010000",
      );
    });
  }
}

{
  for (const { theme, width } of themeByWidth([1280, 800])) {
    test(`opens and copies values in a full transcript (${theme}, ${width}px)`, async ({
      page,
    }, info) => {
      const url = "https://example.com/resend/webhook?mode=test&source=chat";
      const namedUrl = "https://example.com/dashboard/webhooks";
      const bareUrl = "https://example.com/docs/webhooks";
      const root = page.locator("html");
      page.setDefaultTimeout(8000);
      page.setDefaultNavigationTimeout(30000);
      await page.setViewportSize({ width, height: 1380 });
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (value: string) => {
              document.documentElement.dataset.fixtureClipboard = value;
            },
          },
        });
      });
      await open(page, { scene: "link-actions", theme, queue: "0", jump: "0" });
      const transcript = page.locator(".agent-transcript");
      const firstPrompt = transcript.getByText("Resend webhook kurulumu için adresi", {
        exact: false,
      });
      const bareLink = transcript.getByRole("link", { name: bareUrl, exact: true });
      await scrollToAsReader(page, firstPrompt);
      await expect(firstPrompt).toBeInViewport();
      await expect(bareLink).toBeInViewport();
      await expect(transcript.getByText("Could not load the changes.")).toHaveCount(0);
      await expect(page.getByText("Could not load background work.")).toHaveCount(0);
      const table = transcript.getByRole("table");
      if (info.project.name === "chromium") {
        await page.screenshot({
          path: resolve(
            `temp/verification/transcript-inline-copy/transcript-${theme}-${width}.png`,
          ),
          animations: "disabled",
        });
        await table.screenshot({
          path: resolve(
            `temp/verification/transcript-table-inline-copy/table-${theme}-${width}.png`,
          ),
          animations: "disabled",
        });
      }

      const inlineUrl = transcript.getByRole("link", { name: url, exact: true });
      await inlineUrl.press("Enter");
      await expect(root).toHaveAttribute("data-fixture-opened-url", url);
      for (const [name, href] of [
        ["Webhook ayarları", namedUrl],
        [bareUrl, bareUrl],
      ]) {
        await transcript.getByRole("link", { name, exact: true }).click();
        await expect(root).toHaveAttribute("data-fixture-opened-url", href);
      }

      await inlineUrl.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Copy link", exact: true }).click();
      await expect(root).toHaveAttribute("data-fixture-clipboard", url);
      await expect(page.getByRole("tooltip")).toHaveText("Copied");
      const prose = transcript.locator(".agent-markdown :is(p, li):not(td *)");
      await expect(prose.getByRole("button", { name: /^Copy (value|link)$/ })).toHaveCount(0);
      for (const value of [
        "email.bounced",
        "email.complained",
        "demo.example.com",
        "192.0.2.10",
        "RESEND_API_KEY",
        "RESEND_WEBHOOK_SECRET",
      ]) {
        const token = transcript.getByRole("button", { name: value, exact: true }).first();
        await expect(token.locator("code")).toHaveCSS("font-style", "normal");
        if (value === "192.0.2.10") await token.press("Space");
        else await token.click();
        await expect(root).toHaveAttribute("data-fixture-clipboard", value);
        await expect(page.getByRole("tooltip")).toHaveText("Copied");
        if (value === "demo.example.com" && info.project.name === "chromium") {
          await page.screenshot({
            path: resolve(`temp/verification/transcript-inline-copy/copied-${theme}-${width}.png`),
            animations: "disabled",
          });
        }
      }
      await expect(table.getByRole("button", { name: "Copy value", exact: true })).toHaveCount(0);
      for (const value of ["RESEND_API_KEY", "RESEND_WEBHOOK_SECRET"]) {
        const cell = table.getByRole("cell", { name: value, exact: false });
        const token = cell.getByRole("button", { name: value, exact: true });
        await root.evaluate((element) => element.removeAttribute("data-fixture-clipboard"));
        await token.click();
        await expect(root).toHaveAttribute("data-fixture-clipboard", value);
        await expect(page.getByRole("tooltip")).toHaveText("Copied");
      }
      const file = transcript.getByRole("link", { name: "webhook-runbook.md" });
      await file.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Copy value", exact: true }).click();
      await expect(root).toHaveAttribute("data-fixture-clipboard", "docs/webhook-runbook.md");
      await file.click();
      await expect(root).toHaveAttribute(
        "data-fixture-opened-file",
        "/fixture/docs/webhook-runbook.md",
      );
      await transcript.getByRole("button", { name: "Copy code", exact: true }).click();
      await expect(root).toHaveAttribute(
        "data-fixture-clipboard",
        '{ "type": "email.bounced", "data": { "email_id": "demo-123" } }',
      );
    });
  }
}

for (const theme of ["light", "dark"] as const) {
  test(`closes chat image previews with Escape (${theme})`, async ({ page, browserName }) => {
    page.setDefaultTimeout(8000);
    page.setDefaultNavigationTimeout(30000);
    await page.setViewportSize({ width: 1280, height: 920 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
    await open(page, { scene: "files", theme, queue: "0", jump: "0" });
    const transcript = page.locator(".agent-transcript");
    const prompt = transcript.getByText("Kurulum görselini, videoyu ve tamamlanma sesini", {
      exact: false,
    });
    await scrollToAsReader(page, prompt);
    const opener = transcript.getByRole("button", { name: "arayuz.png", exact: true });
    await scrollToAsReader(page, opener);
    await opener.click();
    const preview = page.getByRole("dialog", { name: "Image preview: arayuz.png" });
    const fullImage = preview.getByRole("img", { name: "arayuz.png", exact: true });
    await expect
      .poll(() => fullImage.evaluate((image) => (image as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    if (browserName === "chromium") {
      await page.screenshot({
        path: `temp/verification/transcript-image-escape/full-image-${theme}.png`,
      });
    }
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    await expect(opener).toBeFocused();

    const missing = transcript.getByRole("link", { name: "eski-arayuz.png", exact: true });
    await scrollToAsReader(page, missing);
    await missing.click();
    const errorPreview = page.getByRole("dialog", { name: "Image preview: eski-arayuz.png" });
    await expect(errorPreview.getByRole("button", { name: "Retry", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(errorPreview).toHaveCount(0);
    await expect(missing).toBeFocused();
  });

  test(`shows compact subagent states with active motion in a full transcript (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 920 });
    await page.emulateMedia({ reducedMotion: "no-preference", colorScheme: theme });
    await open(page, { scene: "files", agents: "1", theme, queue: "0", jump: "0" });
    const transcript = page.locator(".agent-transcript");
    const group = transcript.locator('[data-subagent-list="7"]');
    const summary = transcript.locator("[data-subagent-summary] > summary");
    await scrollToAsReader(page, summary);
    await expect(summary).toHaveAttribute("aria-expanded", "true");
    await summary.click();
    // Closed: the summary counts the group. Only runs needing attention appear below it.
    await expect(summary).toContainText("7 subagents");
    await expect(summary).toHaveAttribute("aria-expanded", "false");
    await expect(transcript.locator("[data-subagent-summary]")).toHaveAttribute(
      "data-subagent-summary",
      "needsInput",
    );
    for (const text of ["Needs input", "1 failed", "1 interrupted", "1 stopped"]) {
      await expect(summary).toContainText(text);
    }
    await expect(group.locator("[data-subagent-state]")).toHaveCount(3);
    await expect(group.getByText("Failed", { exact: true })).toBeVisible();
    await expect(group.getByText("Needs input", { exact: true })).toBeVisible();
    const closedDirectory = "temp/verification/subagent-compact-states";
    await mkdir(closedDirectory, { recursive: true });
    for (const width of [1280, 800, 360, 320]) {
      await page.setViewportSize({ width, height: 920 });
      await scrollToAsReader(page, summary, true);
      await expect(summary).toBeInViewport();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(0);
      expect(
        await summary.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
      const dock = page.locator("[data-activity-status-row]");
      const waiting = dock.locator('[data-dock-figure="waiting"]');
      const outcomes = dock.locator('[data-dock-figures="outcomes"]');
      await expect(waiting).toBeVisible();
      await expect(outcomes).toBeVisible();
      const end = await waiting.evaluate((node) => node.getBoundingClientRect().right);
      const start = await outcomes.evaluate((node) => node.getBoundingClientRect().left);
      expect(start - end, `gap between waiting and outcomes at ${width}px`).toBeGreaterThanOrEqual(
        4,
      );
      await page.screenshot({ path: `${closedDirectory}/closed-${theme}-${width}.png` });
    }
    await page.setViewportSize({ width: 1280, height: 920 });
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(summary).toHaveAttribute("aria-expanded", "true");
    await scrollToAsReader(page, group);
    await expect(group.locator("[data-subagent-state]")).toHaveCount(7);
    // Every row says its state in words, the running ones included.
    await expect(group.getByText("Running", { exact: true })).toHaveCount(1);
    const completed = group.locator('[data-subagent-lifecycle="done"]');
    await expect(completed).toHaveCount(2);
    await expect(completed.getByText("Done", { exact: true })).toHaveCount(2);
    for (const label of ["Needs input", "Failed", "Stopped"]) {
      await expect(group.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(transcript.getByText("Interrupted", { exact: true })).toBeVisible();
    await expect(
      group.locator("button[aria-description]").filter({ hasText: "Demo seed yolunu doğrula" }),
    ).toHaveAttribute("aria-description", /Running.*2 steps/);
    // No run has a known total, so there is no bar; the running row's own mark carries the motion.
    await expect(group.getByRole("progressbar")).toHaveCount(0);
    const running = group
      .locator("button[data-subagent-open]")
      .filter({ hasText: "Demo seed yolunu doğrula" });
    await expect
      .poll(() =>
        running.evaluate((node) => ({
          preference: document.documentElement.dataset.decorativeMotion,
          reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
          moving: node
            .getAnimations({ subtree: true })
            .some((animation) => animation.playState === "running"),
        })),
      )
      .toMatchObject({ moving: true });
    const directory = "temp/verification/subagent-compact-states";
    await mkdir(directory, { recursive: true });
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 920 });
      await scrollToAsReader(page, group);
      await expect(group).toBeInViewport();
      await page.screenshot({ path: `${directory}/agent-states-${theme}-${width}.png` });
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect
      .poll(() =>
        running.evaluate(
          (node) =>
            node
              .getAnimations({ subtree: true })
              .filter((animation) => animation.playState === "running").length,
        ),
      )
      .toBe(0);
  });

  test(`shows file and media previews in a full transcript (${theme})`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "The capture uses the desktop Chromium media path");
    await page.setViewportSize({ width: 800, height: 1960 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
    await open(page, { scene: "files", theme, queue: "0", jump: "0" });
    const transcript = page.locator(".agent-transcript");
    const firstPrompt = transcript.getByText("Resend webhook kurulumu için adresi", {
      exact: false,
    });
    await scrollToAsReader(page, firstPrompt);
    const image = transcript.getByRole("img", { name: "arayuz.png", exact: true });
    const video = transcript.locator('video[aria-label="Kurulum videosu"]');
    const audio = transcript.locator('audio[aria-label="tamamlandi.wav"]');
    await expect
      .poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    await expect(transcript.getByRole("link", { name: "arayuz.png", exact: true })).toHaveCount(1);
    await expect(video).toHaveJSProperty("videoWidth", 384);
    await expect
      .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).duration))
      .toBeGreaterThan(0);
    for (const name of [
      "eski-arayuz.png",
      "eski-kurulum.mp4",
      "eski-ses.wav",
      "eski-rapor.pdf",
      "taslak.docx",
      "eski-kurulum.html",
      "onceki.ts",
      "eski-ayarlar.json",
      "eski-paket.zip",
    ]) {
      await expect(
        transcript.getByRole("link", { name, exact: true }).locator(".file-ref-label"),
      ).toHaveCSS("text-decoration-line", "line-through");
    }
    for (const name of [
      "rapor.pdf",
      "ozet.docx",
      "kurulum.html",
      "ornek.ts",
      "ayarlar.json",
      "paket.zip",
    ]) {
      await expect(
        transcript.getByRole("link", { name, exact: true }).locator(".file-ref-label"),
      ).toHaveCSS("text-decoration-line", "none");
    }
    const directory = "temp/verification/transcript-files";
    await mkdir(directory, { recursive: true });
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 1960 });
      const overflow = await transcript.evaluate(
        (element) => element.scrollHeight - element.clientHeight,
      );
      if (overflow > 0) await page.setViewportSize({ width, height: 1960 + overflow + 32 });
      await scrollToAsReader(page, firstPrompt);
      await expect(firstPrompt).toBeInViewport();
      await expect(
        transcript.getByRole("link", { name: "eski-paket.zip", exact: true }),
      ).toBeInViewport();
      await page.screenshot({
        path: `${directory}/transcript-${theme}-${width}.png`,
        animations: "disabled",
      });
    }

    await video.locator("..").getByRole("button", { name: "Play", exact: true }).first().click();
    await expect
      .poll(() => video.evaluate((element) => (element as HTMLVideoElement).currentTime))
      .toBeGreaterThan(0);
    await audio.locator("..").getByRole("button", { name: "Play", exact: true }).click();
    await expect
      .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
      .toBeGreaterThan(0);
    await expect(video).toHaveJSProperty("paused", true);
  });

  test(`clicking the transcript and pressing Escape leaves no visible outline (${theme})`, async ({
    page,
  }) => {
    await open(page, { theme, scene: "interleaved", streaming: "1" });
    const transcript = page.locator(".agent-transcript");
    await transcript.click({ position: { x: 8, y: 20 } });
    await page.keyboard.press("Escape");
    await expect(transcript).toBeFocused();
    const outline = await transcript.evaluate((element, transparent) => {
      const { outlineColor, outlineStyle, outlineWidth } = getComputedStyle(element);
      return outlineStyle !== "none" && outlineColor !== transparent && outlineWidth !== "0px";
    }, TRANSPARENT);
    expect(outline).toBe(false);
  });
}

for (const theme of ["light", "dark"] as const)
  for (const width of [1280, 800])
    test(`a provider switch names the model that continued ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await open(page, { scene: "switch", theme });
      const codex = page.getByRole("separator", { name: /^Continued with Codex, .*6\.1-Sol$/ });
      const claude = page.getByRole("separator", { name: "Continued with Claude Code, Opus 5.5" });
      // The first turns are not mounted until the reader scrolls up to them.
      await page.mouse.move(width / 2, 400);
      await expect(async () => {
        await page.mouse.wheel(0, -1200);
        await expect(codex).toBeInViewport({ timeout: 500 });
      }).toPass({ timeout: 15_000 });
      await expect(claude).toBeVisible();
      await page.screenshot({
        path: `temp/verification/model-picker-fixes/divider-${theme}-${width}.png`,
      });
    });

async function resolveColor(page: Page, css: string): Promise<Rgba> {
  return page.evaluate((value) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return { r, g, b, a };
  }, css);
}
// Buttons ease their ink in (Arc Button transitions `color`), and worstContrast has just hidden and
// restored it, so a slow runner would read a half-transparent mid-transition color as black.
const inkOf = async (page: Page, locator: Locator) =>
  resolveColor(
    page,
    await locator.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished.catch(() => {})));
      return getComputedStyle(el).color;
    }),
  );

const luminance = ({ r, g, b }: Rgba) => {
  const [lr, lg, lb] = [r, g, b].map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
};

// Worst contrast of each `ink` against every pixel behind the reply. The text is made transparent
// and icons, chips, code cards and guide lines (which carry their own ink and fill) are hidden,
// the reply is captured once, and each captured pixel is compared, so the measure is the real
// composite without repeating the 3200px screenshot per ink.
/** The answer's own prose; notes folded into the work take the chrome ink. */
const answerText = (reply: Locator) =>
  reply.locator(".agent-markdown:not(.zen-fold-prose .agent-markdown) p").first();

async function worstContrasts(page: Page, reply: Locator, inks: Rgba[]): Promise<number[]> {
  const style = await page.addStyleTag({
    content:
      '[data-transcript-reply] * { transition: none !important; color: transparent !important; -webkit-text-fill-color: transparent !important; border-color: transparent !important; } [data-transcript-reply] *::before, [data-transcript-reply] *::after { visibility: hidden !important; } [data-transcript-reply] :is(svg, img, canvas, button, code, pre, table, .bg-sidebar, [class*="_badge_"], [class*="_appearance_"], [class*="_track_"], [data-transcript-inset]) { visibility: hidden !important; }',
  });
  // A reply taller than the viewport is captured in pieces with the fixed composer and wallpaper
  // stitched in; a viewport that holds the whole reply measures the reply surface only.
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: viewport.width, height: 3200 });
  await expect(reply).toBeVisible();
  const png = await reply.screenshot({ animations: "disabled" });
  await page.setViewportSize(viewport);
  await style.evaluate((node: HTMLElement) => node.remove());
  return page.evaluate(
    async ({ base64, inks }) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(bitmap, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const linear = new Float64Array(256);
      for (let v = 0; v < 256; v++) {
        const s = v / 255;
        linear[v] = s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      }
      const inkLums = inks.map(
        (ink) => 0.2126 * linear[ink.r] + 0.7152 * linear[ink.g] + 0.0722 * linear[ink.b],
      );
      const worst = inkLums.map(() => Infinity);
      // Text never sits in the rounded corners or the padding ring, where the capture shows the
      // wallpaper past the surface edge instead of the surface.
      const edge = 16;
      const width = canvas.width;
      const maxX = width - edge;
      const maxY = canvas.height - edge;
      for (let py = edge; py < maxY; py++) {
        let offset = (py * width + edge) * 4;
        for (let px = edge; px < maxX; px++, offset += 4) {
          const bgLum =
            0.2126 * linear[data[offset]] +
            0.7152 * linear[data[offset + 1]] +
            0.0722 * linear[data[offset + 2]];
          for (let k = 0; k < inkLums.length; k++) {
            const inkLum = inkLums[k];
            const ratio = (Math.max(inkLum, bgLum) + 0.05) / (Math.min(inkLum, bgLum) + 0.05);
            if (ratio < worst[k]) worst[k] = ratio;
          }
        }
      }
      return worst;
    },
    { base64: png.toString("base64"), inks },
  );
}

test.describe("one reply, one surface", () => {
  test("an interleaved reply is one surface and its rows sit inside it", async ({ page }) => {
    await open(page, { scene: "interleaved" });
    const replies = interleavedTurn(page).locator("[data-transcript-reply]");
    await expect(replies).toHaveCount(1);
    const reply = replies.first();
    for (const text of ["I will check the setup first", "The checks pass", "Two agents are idle"])
      await expect(reply.getByText(text).first()).toBeAttached();
    await expect(reply.getByText("bun run check", { exact: true }).first()).toBeAttached();
    // Rows carry no fill of their own; user bubbles, code, tables, inset cards, severity chips and
    // progress tracks are the exceptions.
    const stray = await reply.evaluate((root) =>
      [...root.querySelectorAll<HTMLElement>("*")]
        .filter((el) => {
          if (
            el.closest(
              '[data-chat-message-surface="user"], pre, code, table, [data-transcript-inset], .bg-sidebar, .markdown-code-copy, [class*="_badge_"], [class*="_highlight_"], [class*="_appearance_"], [class*="_track_"]',
            )
          )
            return false;
          const bg = getComputedStyle(el).backgroundColor;
          return bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent";
        })
        .map((el) => `${el.tagName.toLowerCase()}.${el.getAttribute("class") ?? ""}`),
    );
    expect(stray).toEqual([]);
  });

  test("the reply fill does not change while the turn streams", async ({ page }) => {
    await open(page, { scene: "interleaved", streaming: "1" });
    await expect(page.locator('[data-session-streaming="true"]').first()).toBeAttached();
    const streaming = await page
      .locator("[data-transcript-reply]")
      .last()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    await open(page, { scene: "interleaved", streaming: "0" });
    const settled = await page
      .locator("[data-transcript-reply]")
      .last()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(streaming).toBe(settled);
  });
});

test.describe("ink order", () => {
  for (const theme of ["dark", "light"] as const)
    for (const contrastValue of [75, 100, 150])
      test(`body is at least as strong as chrome and actions in ${theme} at contrast ${contrastValue}`, async ({
        page,
      }) => {
        await open(page, { scene: "interleaved", theme, contrast: String(contrastValue) });
        const reply = interleavedReply(page);
        const body = answerText(reply);
        const chrome = reply.getByText("bun run check", { exact: true }).first();
        const action = reply.locator("[data-transcript-actions-row] button").first();
        const [bodyWorst, chromeWorst, actionWorst] = await worstContrasts(page, reply, [
          await inkOf(page, body),
          await inkOf(page, chrome),
          await inkOf(page, action),
        ]);
        expect(bodyWorst).toBeGreaterThanOrEqual(chromeWorst);
        expect(bodyWorst).toBeGreaterThanOrEqual(actionWorst);
      });
});

test.describe("imghigh contrast", () => {
  // Bare text is the default at the default image visibility; a stronger image needs the surface.
  for (const theme of ["dark", "light"] as const)
    for (const [name, bodyFloor, look] of [
      ["the default look", 4.5, { opacity: "0.24" }],
      ["a reading surface over the strongest image", 7, { opacity: "0.65", surface: "column" }],
    ] as const)
      test(`body reaches ${bodyFloor}:1 and chrome 4.5:1 with ${name} in ${theme}`, async ({
        page,
      }) => {
        test.slow();
        await open(page, { scene: "interleaved", theme, bg: "image", ...look });
        const reply = interleavedReply(page);
        const body = answerText(reply);
        const chrome = reply.getByText("bun run check", { exact: true }).first();
        const [bodyWorst, chromeWorst] = await worstContrasts(page, reply, [
          await inkOf(page, body),
          await inkOf(page, chrome),
        ]);
        expect(bodyWorst).toBeGreaterThanOrEqual(bodyFloor);
        expect(chromeWorst).toBeGreaterThanOrEqual(4.5);
      });
});

test.describe("hover", () => {
  test("hover moves chrome to body ink and keeps the font weight", async ({ page }) => {
    await open(page, { scene: "interleaved" });
    const reply = interleavedReply(page);
    const row = reply.getByText("bun run check", { exact: true }).first();
    const body = answerText(reply);
    const weightBefore = await row.evaluate((el) => getComputedStyle(el).fontWeight);
    await row.hover();
    const weightAfter = await row.evaluate((el) => getComputedStyle(el).fontWeight);
    expect(weightAfter).toBe(weightBefore);
    // Dark theme only: hover may brighten chrome up to the body ink, never past it.
    const chromeHover = luminance(await inkOf(page, row));
    const bodyInk = luminance(await inkOf(page, body));
    expect(chromeHover).toBeLessThanOrEqual(bodyInk + 1e-6);
  });
});

test.describe("trigger", () => {
  test("every openable row opens from its left, middle, right and arrow points", async ({
    page,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1280, height: 1200 });
    await open(page, { scene: "interleaved" });
    const expand = interleavedReply(page).getByRole("button", { name: "Show more", exact: true });
    for (let remaining = await expand.count(); remaining > 0; remaining -= 1) {
      await scrollToAsReader(page, expand.first(), true);
      await expand.first().click();
    }
    const summaries = page.locator("[data-transcript-reply] details > summary");
    const count = await summaries.count();
    expect(count).toBeGreaterThan(0);
    for (let index = 0; index < count; index++) {
      const summary = summaries.nth(index);
      const details = summary.locator("xpath=..");
      await scrollToAsReader(page, summary, true);
      await page.mouse.move(0, 0);
      // The arrow is always visible at rest.
      await expect(summary.locator("svg").last()).toHaveCSS("opacity", "1");
      let expected = await details.evaluate((node: HTMLDetailsElement) => node.open);
      for (const name of ["left", "middle", "right", "arrow"] as const) {
        await scrollToAsReader(page, summary, true);
        // A late tail adjustment can move the row even after two identical bounds.
        // Hit-test in one frame and let Playwright follow the row through the click.
        const hitTest = () =>
          summary.evaluate((node, part) => {
            const box = node.getBoundingClientRect();
            const arrows = node.querySelectorAll("svg");
            const arrow = arrows[arrows.length - 1].getBoundingClientRect();
            // The hover wash overhangs the clipped gutter by 6px.
            const x = {
              left: box.left + 8,
              middle: box.left + box.width / 2,
              right: box.right - 8,
              arrow: arrow.left + arrow.width / 2,
            }[part];
            const y = part === "arrow" ? arrow.top + arrow.height / 2 : box.top + box.height / 2;
            const hit = document.elementFromPoint(x, y);
            if (!hit || !node.contains(hit)) return null;
            return {
              position: { x: x - box.left - node.clientLeft, y: y - box.top - node.clientTop },
              onAction: !!hit.closest("button, a, [role=button]"),
            };
          }, name);
        let point = await hitTest();
        if (!point) {
          // A late layout shift can move the row behind the dock. Recenter before clicking.
          await scrollToAsReader(page, summary, true);
          point = await hitTest();
        }
        expect(point, `${name} point of row ${index}`).not.toBeNull();
        // A file chip or action inside the row owns its own click; only bare row points toggle.
        if (point!.onAction) continue;
        await summary.click({ position: point!.position });
        expected = !expected;
        await expect(details, `${name} click on row ${index}`).toHaveJSProperty("open", expected);
      }
    }
  });

  test("a row without steps has no arrow and a click opens nothing", async ({ page }) => {
    await open(page, { scene: "interleaved" });
    const reply = interleavedReply(page);
    const row = reply.getByText("Contrast check", { exact: true }).first();
    await expect(row).toBeAttached();
    // The group's own summary line may name the run; the run itself is not a disclosure.
    await expect(
      reply.locator("details:not([data-subagent-summary]) > summary:has-text('Contrast check')"),
    ).toHaveCount(0);
    const openBefore = await reply.locator("details[open]").count();
    // The card's one action covers its face (it opens the run's own panel), so the click lands on it.
    await reply
      .locator("[data-subagent-card-action]")
      .and(reply.getByRole("button", { name: "Open Contrast check in its own panel" }))
      .click();
    await expect(reply.locator("details[open]")).toHaveCount(openBefore);
  });

  test("Enter and Space open and close a row from the keyboard", async ({ page }) => {
    await open(page, { scene: "interleaved" });
    const summary = page.locator("[data-transcript-reply] details > summary").first();
    const details = summary.locator("xpath=..");
    const initial = await details.evaluate((node: HTMLDetailsElement) => node.open);
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(details).toHaveJSProperty("open", !initial);
    await page.keyboard.press("Space");
    await expect(details).toHaveJSProperty("open", initial);
  });

  // shortcut: the Appearance > Chat controls need the Appearance page fixture, which this spec does
  // not load; their attribute and variable wiring is covered by the appearance unit tests.
  test.skip("Chat settings controls rewrite the preview root", async () => {});
});

test.describe("surface modes", () => {
  test("reply paints the surface, column paints the column, off paints nothing", async ({
    page,
  }) => {
    for (const mode of ["reply", "column", "off"] as const) {
      await open(page, { scene: "interleaved", surface: mode }, false);
      await expect(page.locator("html")).toHaveAttribute("data-transcript-surface", mode);
      const replyFill = await interleavedReply(page).evaluate(
        (el) => getComputedStyle(el).backgroundColor,
      );
      const columnFill = await page
        .locator(".transcript-content")
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor);
      if (mode === "reply") expect(replyFill).not.toBe(TRANSPARENT);
      if (mode === "column") {
        expect(replyFill).toBe(TRANSPARENT);
        expect(columnFill).not.toBe(TRANSPARENT);
      }
      if (mode === "off") expect(replyFill).toBe(TRANSPARENT);
    }
  });

  test("actions=hover shows the action row only while its reply is hovered", async ({ page }) => {
    await open(page, { actions: "hover" });
    const reply = page.locator("[data-transcript-reply]").first();
    const row = reply.locator("[data-transcript-actions-row]").first();
    await page.mouse.move(0, 0);
    await expect(row).toHaveCSS("opacity", "0");
    await scrollToAsReader(page, reply, true);
    await reply.hover();
    await expect(row).toHaveCSS("opacity", "1");
  });

  test("actions=always keeps the action row quiet until its reply is hovered", async ({ page }) => {
    await open(page, { actions: "always" });
    const reply = page.locator("[data-transcript-reply]").first();
    const row = reply.locator("[data-transcript-actions-row]").first();
    await page.mouse.move(0, 0);
    await expect(row).toHaveCSS("opacity", "0.68");
    await scrollToAsReader(page, reply, true);
    await reply.hover();
    await expect(row).toHaveCSS("opacity", "1");
  });

  test("actions rows keep uniform icon sizes and matching timestamp typography", async ({
    page,
  }) => {
    await mkdir("temp/verification/transcript-audit", { recursive: true });
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 800] as const) {
        await page.setViewportSize({ width, height: 820 });
        await open(page, { actions: "always", theme }, false);
        const turn = page.locator("[data-transcript-turn]").first();
        const userActionButton = turn.locator(".user-message-actions button").first();
        await userActionButton.focus();
        const replyRow = turn.locator("[data-transcript-actions-row]").first();
        await scrollToAsReader(page, replyRow, true);
        const receipt = turn.locator("[data-transcript-receipt]").first();
        await expect(receipt.locator("time")).toBeVisible();
        await expect(receipt).not.toContainText("Opus 5.5");
        const metrics = await turn.evaluate((root) => {
          const svgs = [
            ...root.querySelectorAll(".user-message-actions button svg"),
            ...root.querySelectorAll("[data-transcript-actions-row] button svg"),
          ].map((svg) => {
            const box = svg.getBoundingClientRect();
            return { w: Math.round(box.width * 10) / 10, h: Math.round(box.height * 10) / 10 };
          });
          const buttons = [
            ...root.querySelectorAll(".user-message-actions button"),
            ...root.querySelectorAll("[data-transcript-actions-row] button"),
          ].map((button) => {
            const box = button.getBoundingClientRect();
            return { w: Math.round(box.width * 10) / 10, h: Math.round(box.height * 10) / 10 };
          });
          const times = [
            ...root.querySelectorAll(".user-message-actions time"),
            ...root.querySelectorAll("[data-transcript-actions-row] time"),
          ].map((el) => getComputedStyle(el).fontSize);
          return { svgs, buttons, times };
        });
        expect(metrics.svgs.length).toBeGreaterThanOrEqual(4);
        const firstSvg = metrics.svgs[0]!;
        for (const svg of metrics.svgs) {
          expect(Math.abs(svg.w - firstSvg.w)).toBeLessThanOrEqual(0.5);
          expect(Math.abs(svg.h - firstSvg.h)).toBeLessThanOrEqual(0.5);
        }
        const firstBtn = metrics.buttons[0]!;
        for (const btn of metrics.buttons) {
          expect(Math.abs(btn.h - firstBtn.h)).toBeLessThanOrEqual(0.5);
        }
        if (metrics.times.length >= 2) {
          for (const fontSize of metrics.times) {
            expect(fontSize).toBe(metrics.times[0]);
          }
        }
        await turn.screenshot({
          path: `temp/verification/transcript-audit/transcript-${theme}-${width}.png`,
          animations: "disabled",
        });
      }
    }
  });

  test("reduced transparency makes the reading surface opaque and drops the backdrop filter", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "Emulation.setEmulatedMedia is Chromium-only");
    await open(page, { scene: "interleaved", bg: "image", surface: "column" });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
    });
    const surface = page.locator("[data-transcript-content]");
    await expect(surface).toHaveCSS("backdrop-filter", "none");
    const fill = await resolveColor(
      page,
      await surface.evaluate((el) => getComputedStyle(el).backgroundColor),
    );
    expect(fill.a).toBe(255);
  });
});

{
  for (const { theme, width } of themeByWidth([1280, 800])) {
    test.describe(`a new chat from a reply (${theme}, ${width} px)`, () => {
      test.use({ viewport: { width, height: 800 } });
      test.beforeEach(({ page }) => page.emulateMedia({ reducedMotion: "reduce" }));
      const reply = (page: Page) =>
        page.locator("[data-transcript-turn]").filter({ hasText: "The shop has filters now." });
      // Branch is a secondary action: it sits in the reply's More menu.
      const more = (page: Page) =>
        reply(page).getByRole("button", { name: "More actions", exact: true });
      const action = (page: Page) =>
        page
          .getByRole("menu", { name: "More actions" })
          .getByRole("menuitem", { name: "Branch from here" });
      // An earlier reply's actions appear only while it is hovered, so point at it first.
      const clickAction = async (page: Page) => {
        await reply(page).locator("[data-transcript-reply]").hover();
        await more(page).click();
        await action(page).click();
      };
      const origin = (page: Page) =>
        page.getByRole("button", { name: "Branched from Shop search" });
      const requests = (page: Page) =>
        page.evaluate(() => (window as unknown as { branchRequests: string[] }).branchRequests);
      const expectBranch = async (page: Page) => {
        await expect(origin(page)).toBeVisible();
        await expect(page.getByText("The shop has filters now.")).toBeVisible();
        await expect(page.getByText("The shop has sorting now.")).toHaveCount(0);
      };

      test("opens the history up to the reply and links back, by keyboard", async ({ page }) => {
        await open(page, { theme, scene: "branch" });
        await more(page).focus();
        await page.keyboard.press("Enter");
        await expect(action(page)).toBeVisible();
        // Type-ahead reaches the row from the keyboard, then Enter picks it.
        await page.keyboard.press("b");
        await expect(action(page)).toBeFocused();
        await page.keyboard.press("Enter");
        await expectBranch(page);
        await origin(page).focus();
        await page.keyboard.press("Enter");
        await expect(page.getByText("The shop has sorting now.")).toBeVisible();
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      });

      for (const [place, note] of [
        ["projectFolder", "This chat works in the project folder"],
        ["newWorktree", "This chat works in a new worktree"],
        ["otherFolder", "This chat works in a different folder"],
      ])
        test(`says when the files can differ: ${place}`, async ({ page }) => {
          await open(page, { theme, scene: "branch", place });
          await clickAction(page);
          await expectBranch(page);
          await expect(page.locator("[data-branch-origin]").getByText(note)).toBeVisible();
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow).toBeLessThanOrEqual(0);
        });

      // The request, retry and approval cases assert neither colour nor layout: one run covers them.
      if (width !== 1280) return;

      test("shows progress and sends one request for two clicks", async ({ page }) => {
        await open(page, { theme, scene: "branch", result: "wait" });
        await clickAction(page);
        await expect(
          page.locator("[data-toast-item]").filter({ hasText: "Creating a new chat…" }),
        ).toBeVisible();
        await clickAction(page);
        expect(await requests(page)).toEqual(["branch-1"]);
      });

      test("says why a refused request failed, and Retry sends a new one", async ({ page }) => {
        await open(page, { theme, scene: "branch", result: "fail" });
        await clickAction(page);
        const notice = page
          .locator("[data-toast-item]")
          .filter({ hasText: "The new chat could not be created." });
        await expect(notice).toBeVisible();
        await notice.getByRole("button", { name: "Retry" }).click();
        await expectBranch(page);
        expect(await requests(page)).toEqual(["branch-1", "branch-2"]);
      });

      test("Retry repeats a request that may have run", async ({ page }) => {
        await open(page, { theme, scene: "branch", result: "uncertain" });
        await clickAction(page);
        await page.getByRole("button", { name: "Retry" }).click();
        await expectBranch(page);
        expect(await requests(page)).toEqual(["branch-1", "branch-1"]);
      });

      test("is unavailable while an approval before the reply is open", async ({ page }) => {
        await open(page, { theme, scene: "branch", approval: "open" });
        await reply(page).locator("[data-transcript-reply]").hover();
        await more(page).click();
        await expect(action(page)).toBeDisabled();
      });
    });
  }
}

test.describe("user message spacing and hidden action hit targets", () => {
  for (const width of [320, 800, 1280]) {
    test(`aligns consecutive prompts and unwraps a long prompt at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 960 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const excerpt = width !== 800;
      await open(page, {
        scene: "prompt-layout",
        queue: "0",
        jump: "0",
        ...(excerpt ? { excerpt: "1" } : {}),
      });
      const bubble = (id: string) =>
        page.locator(`[data-prompt-anchor="${id}"] .user-message-bubble`);
      const brief = (await bubble("brief").boundingBox())!;
      const next = (await bubble("next").boundingBox())!;
      const footer = (await page
        .locator('[data-prompt-anchor="brief"] .user-message-actions')
        .boundingBox())!;
      const gap = next.y - brief.y - brief.height - footer.height;
      expect(gap).toBeGreaterThanOrEqual(4);
      if (width >= 800) expect(gap).toBeLessThanOrEqual(22);
      const long = bubble("long");
      const text = long.locator("[data-selectable-agent-response]");
      const expand = long.getByRole("button", {
        name: excerpt ? "Show full long text" : "Show more",
        exact: true,
      });
      await expect(expand).toBeVisible();
      await expect(long.locator("[data-prompt-overflow]")).not.toHaveCSS("mask-image", "none");
      const collapsed = (await long.boundingBox())!;
      expect(Math.abs(collapsed.x + collapsed.width - brief.x - brief.width)).toBeLessThanOrEqual(
        1,
      );
      await expand.press("Enter");
      await expect(text).toHaveCSS("mask-image", "none");
      expect((await long.boundingBox())!.height).toBeGreaterThan(collapsed.height);
      for (const row of await page.locator(".user-message-row").all()) {
        const actions = (await row.locator(".user-message-actions").boundingBox())!;
        const box = (await row.locator(".user-message-bubble").boundingBox())!;
        expect(actions.y).toBeGreaterThanOrEqual(box.y + box.height);
        expect(actions.x + actions.width).toBeCloseTo(box.x + box.width, 0);
        expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      }
      await long.getByRole("button", { name: "Show less", exact: true }).press("Enter");
      await expect(expand).toBeVisible();
      expect((await long.boundingBox())!.height).toBe(collapsed.height);
    });
  }

  test("scrolls a long list of steps only inside the expanded work fold", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, { scene: "prompt-layout", queue: "0", jump: "0" });
    await page.locator(".transcript-fold-line details:not([open]) > summary").click();
    const fold = page.locator(".zen-fold-window");
    const phase = fold.locator(".zen-phase-live").first();
    await expect(phase).toHaveCSS("overflow-y", "visible");
    await expect(phase).toHaveCSS("mask-image", "none");
    await expect(fold.getByRole("button", { name: "Show more", exact: true })).toHaveCount(0);
    await expect
      .poll(() => fold.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeGreaterThan(10);
    await fold.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    expect(await fold.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    expect(await phase.evaluate((el) => el.scrollTop)).toBe(0);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`keeps short user rows compact without hover jump and blocks hidden action clicks (${theme})`, async ({
      page,
      browserName,
    }) => {
      await page.setViewportSize({ width: 900, height: 800 });
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
      await open(page, { scene: "files", agents: "1", theme, queue: "0", jump: "0" });
      const row = page.locator('[data-prompt-anchor="agent-states-user"]');
      const bubble = row.locator(".user-message-bubble");
      const actions = row.locator(".user-message-actions");
      const nextReply = page
        .locator('[data-transcript-turn="agent-states-user"] [data-transcript-reply]')
        .first();
      await scrollToAsReader(page, row, true);
      await page.mouse.move(0, 0);

      await expect(actions).toHaveCSS("opacity", "0");
      await expect(actions).toHaveCSS("pointer-events", "none");

      const restMetrics = await row.evaluate((node) => {
        const rowRect = node.getBoundingClientRect();
        const bubbleRect = node.querySelector(".user-message-bubble")!.getBoundingClientRect();
        const actionButtons = [
          ...node.querySelectorAll<HTMLButtonElement>(".user-message-actions button"),
        ];
        const hitActionAtRest = actionButtons.some((button) => {
          const rect = button.getBoundingClientRect();
          const hit = document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          );
          return !!hit?.closest(".user-message-actions button");
        });
        return {
          rowHeight: rowRect.height,
          bubbleHeight: bubbleRect.height,
          bubbleTop: bubbleRect.top,
          buttonCount: actionButtons.length,
          hitActionAtRest,
        };
      });
      const replyTopBefore = (await nextReply.boundingBox())!.y;
      expect(restMetrics.buttonCount).toBeGreaterThan(0);
      expect(restMetrics.hitActionAtRest).toBe(false);
      const actionBox = (await actions.boundingBox())!;
      const bubbleBox = (await bubble.boundingBox())!;
      expect(
        restMetrics.rowHeight - restMetrics.bubbleHeight - actionBox.height,
      ).toBeLessThanOrEqual(10);
      expect(actionBox.y).toBeGreaterThanOrEqual(bubbleBox.y + bubbleBox.height);
      expect(actionBox.x + actionBox.width).toBeCloseTo(bubbleBox.x + bubbleBox.width, 0);

      // Hover reveals actions with pointer-events enabled and zero vertical shift.
      await bubble.hover();
      await expect(actions).toHaveCSS("opacity", "1");
      await expect(actions).toHaveCSS("pointer-events", "auto");
      const hoverBubbleTop = (await bubble.boundingBox())!.y;
      const replyTopAfter = (await nextReply.boundingBox())!.y;
      expect(Math.abs(hoverBubbleTop - restMetrics.bubbleTop)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(replyTopAfter - replyTopBefore)).toBeLessThanOrEqual(0.5);

      const copy = actions.getByRole("button", { name: "Copy message", exact: true });
      const copyBox = (await copy.boundingBox())!;
      const hitWhileHovered = await copy.evaluate(
        (button, point) => {
          const hit = document.elementFromPoint(point.x, point.y);
          return hit === button || button.contains(hit);
        },
        { x: copyBox.x + copyBox.width / 2, y: copyBox.y + copyBox.height / 2 },
      );
      expect(hitWhileHovered).toBe(true);

      // Keyboard focus reveals actions even when the pointer is outside the row.
      await page.mouse.move(0, 0);
      await expect(actions).toHaveCSS("opacity", "0");
      await copy.focus();
      await expect(copy).toBeFocused();
      await expect(actions).toHaveCSS("opacity", "1");
      await expect(actions).toHaveCSS("pointer-events", "auto");

      const directory = process.env.BYCODA_TRANSCRIPT_EVIDENCE;
      if (directory && browserName === "chromium") {
        await mkdir(directory, { recursive: true });
        for (const width of [1280, 800]) {
          await page.setViewportSize({ width, height: 800 });
          await scrollToAsReader(page, row, true);
          await page.mouse.move(0, 0);
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await expect(actions).toHaveCSS("opacity", "0");
          await page.screenshot({
            path: `${directory}/user-spacing-rest-${theme}-${width}.png`,
            animations: "disabled",
          });
          await bubble.hover();
          await expect(actions).toHaveCSS("opacity", "1");
          await page.screenshot({
            path: `${directory}/user-spacing-hover-${theme}-${width}.png`,
            animations: "disabled",
          });
        }
      }
    });
  }

  test("touch keeps user message actions visible and interactive without hover", async ({
    browser,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "Touch device emulation is Chromium-only");
    const context = await browser.newContext({
      hasTouch: true,
      isMobile: true,
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    await open(page, { scene: "files", agents: "1", theme: "light", queue: "0", jump: "0" });
    const row = page.locator('[data-prompt-anchor="agent-states-user"]');
    const actions = row.locator(".user-message-actions");
    const copy = actions.getByRole("button", { name: "Copy message", exact: true });
    await scrollToAsReader(page, row, true);
    await expect(actions).toHaveCSS("opacity", "1");
    await expect(actions).toHaveCSS("pointer-events", "auto");
    const box = (await copy.boundingBox())!;
    const hitOnTouch = await copy.evaluate(
      (button, point) => {
        const hit = document.elementFromPoint(point.x, point.y);
        return hit === button || button.contains(hit);
      },
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    );
    expect(hitOnTouch).toBe(true);
    await context.close();
  });
});

test.describe("narrow subagent list responsive layout", () => {
  for (const { theme, width } of [
    { theme: "light" as const, width: 360 },
    { theme: "dark" as const, width: 360 },
    { theme: "dark" as const, width: 320 },
  ]) {
    test(`preserves distinguishable names, metadata, status and stop action at ${width}px (${theme})`, async ({
      page,
      browserName,
    }) => {
      await page.setViewportSize({ width, height: 920 });
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
      await open(page, { scene: "files", agents: "1", theme, queue: "0", jump: "0" });
      const group = page.locator('[data-subagent-list="7"]');
      const summary = page.locator("[data-subagent-summary] > summary");
      await scrollToAsReader(page, summary, true);
      await expect(summary).toHaveAttribute("aria-expanded", "true");
      await scrollToAsReader(page, group, true);
      await page.mouse.move(0, 0);
      await expect(group.locator("[data-subagent-state]")).toHaveCount(7);

      const measurements = await group.evaluate((root) => {
        const listRect = root.getBoundingClientRect();
        const rows = [...root.querySelectorAll<HTMLButtonElement>("button[data-subagent-open]")];
        return {
          listRight: listRect.right,
          docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          rows: rows.map((button) => {
            const identity = button.querySelector<HTMLElement>("[data-subagent-identity]")!;
            const title = button.querySelector<HTMLElement>("[data-subagent-title]")!;
            const titleNode = title.firstElementChild as HTMLElement;
            // WorkingIndicator nests its truncated label inside a wrapper with an aria-hidden sweep copy.
            const titleLabel =
              titleNode.querySelector<HTMLElement>(":scope > span:not([aria-hidden])") ?? titleNode;
            const name = [...titleLabel.childNodes]
              .filter((child) => child.nodeType === Node.TEXT_NODE)
              .map((child) => child.textContent ?? "")
              .join("")
              .trim();
            const state = button.querySelector<HTMLElement>("[data-subagent-state]")!;
            const stop = button.parentElement?.querySelector<HTMLButtonElement>(
              ":scope > button:not([data-subagent-open])",
            );
            const idRect = identity.getBoundingClientRect();
            const titleRect = title.getBoundingClientRect();
            // The state's mark leads the first line; its word and the time stand below the name.
            const stateParts = [...state.children]
              .slice(1)
              .map((part) => part.getBoundingClientRect());
            const stopRect = stop?.getBoundingClientRect();
            return {
              name,
              titleWidth: titleRect.width,
              titleOverflowPx: titleLabel.scrollWidth - titleLabel.clientWidth,
              identityBottom: idRect.bottom,
              stateTop: Math.min(...stateParts.map((part) => part.top)),
              stateRight: Math.max(...stateParts.map((part) => part.right)),
              stateText: state.textContent?.trim() ?? "",
              hasStop: !!stop,
              stopRight: stopRect?.right ?? 0,
              stopOverlapsTitle: stopRect ? stopRect.left < titleRect.right - 1 : false,
            };
          }),
        };
      });

      expect(measurements.docOverflow).toBeLessThanOrEqual(0);
      expect(measurements.rows).toHaveLength(7);
      expect(measurements.rows.some((row) => row.hasStop)).toBe(true);
      for (const row of measurements.rows) {
        expect(row.titleWidth, `${row.name} width`).toBeGreaterThanOrEqual(
          width === 360 ? 200 : 165,
        );
        expect(row.stateTop, `${row.name} status below identity`).toBeGreaterThanOrEqual(
          row.identityBottom - 1,
        );
        expect(row.stateRight, `${row.name} status inside list`).toBeLessThanOrEqual(
          measurements.listRight + 1,
        );
        expect(row.stateText, `${row.name} keeps elapsed/step metadata`).toMatch(/\d/);
        if (row.hasStop) {
          expect(row.stopOverlapsTitle, `${row.name} stop does not overlap title`).toBe(false);
          expect(row.stopRight, `${row.name} stop inside list`).toBeLessThanOrEqual(
            measurements.listRight + 1,
          );
        }
      }

      // Similar names stay fully legible at 360px instead of collapsing to "Önce...".
      if (width === 360) {
        for (const name of [
          "Önceki derlemeyi izle",
          "Önceki bağlantıyı denetle",
          "Yayın hedefini denetle",
          "Şema değişikliğini uygula",
        ]) {
          const entry = measurements.rows.find((row) => row.name === name);
          expect(entry, name).toBeDefined();
          expect(
            entry!.titleOverflowPx,
            `${name} should not truncate at 360px`,
          ).toBeLessThanOrEqual(1);
        }
      }

      const directory = process.env.BYCODA_TRANSCRIPT_EVIDENCE;
      if (directory && browserName === "chromium") {
        await mkdir(directory, { recursive: true });
        await page.screenshot({
          path: `${directory}/subagent-list-${theme}-${width}.png`,
          animations: "disabled",
        });
      }
    });
  }
});

test.describe("announcement card theme and toolbar clearance", () => {
  for (const { theme, width } of themeByWidth([710, 390], "dark")) {
    test(`announcement clears the top toolbar, keeps dismiss visible, and matches ${theme} mark (${width}px)`, async ({
      page,
    }) => {
      page.setDefaultTimeout(10_000);
      await page.setViewportSize({ width, height: 501 });
      // Keep OS colorScheme light even in dark mode to verify the applied theme wins over system.
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
      await open(page, { announcement: "1", theme });

      const toolbar = page.locator("[data-session-toolbar]");
      const card = page.locator('[data-toast-region="top-end"] [data-toast-tone="info"]');
      const dismiss = card.getByRole("button", { name: "Dismiss notice" });
      const mark = card.locator("img").first();

      await expect(toolbar).toBeVisible();
      await expect(card).toBeVisible();
      await expect(dismiss).toBeVisible();
      await expect(mark).toHaveAttribute(
        "src",
        theme === "dark"
          ? "/brand/bycoda/mark-small-white.svg"
          : "/brand/bycoda/mark-small-black.svg",
      );

      const toolbarBox = await toolbar.boundingBox();
      const cardBox = await card.boundingBox();
      const dismissOpacity = await dismiss.evaluate((node) => getComputedStyle(node).opacity);
      expect(toolbarBox).not.toBeNull();
      expect(cardBox).not.toBeNull();
      expect(cardBox!.y).toBeGreaterThanOrEqual(toolbarBox!.y + toolbarBox!.height);
      expect(dismissOpacity).toBe("1");
    });
  }
});
