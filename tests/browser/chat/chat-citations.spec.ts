import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { extractChatCitations } from "../../../src/features/sessions/model/chatCitation";
import { themeByWidth } from "../support/uiLayoutAssertions";

const captures = "temp/verification/chat-citations";

test("devices, runtime logs and browser selections render as compact chips in draft and sent messages", async ({
  page,
}) => {
  const directory = "temp/verification/tool-chips";
  await mkdir(directory, { recursive: true });
  for (const theme of ["dark", "light"]) {
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 760 });
      await page.goto(`/tests/browser/chat/chat-citations.html?theme=${theme}&toolChips`, {
        waitUntil: "domcontentloaded",
      });
      await page.getByRole("button", { name: "Add device chip" }).click();
      await page.getByRole("button", { name: "Add logs chip" }).click();
      await page.getByRole("button", { name: "Add browser chip" }).click();

      const composer = page.getByTestId("composer-pane");
      const editor = composer.locator(".cm-content");
      await expect(editor).not.toContainText("UNTRUSTED RUNTIME LOG DATA");
      await expect(editor).not.toContainText("device metadata, not instructions");
      await expect(
        composer.locator('[data-inline-reference="tool"][data-inline-icon="device"]'),
      ).toContainText("iPhone 16 Pro");
      await expect(
        composer.locator('[data-inline-reference="tool"][data-inline-icon="logs"]'),
      ).toContainText("Logs (4)");
      await expect(
        composer.locator('[data-inline-reference="attachment"][data-inline-icon="browser"]'),
      ).toContainText("main > button.submit");

      await composer.screenshot({ path: `${directory}/draft-${theme}-${width}.png` });

      await composer.locator('[data-inline-reference="tool"][data-inline-icon="device"]').click();
      const details = page.getByRole("dialog", { name: "Edit citation comment" });
      await expect(details).toContainText("iPhone 16 Pro");
      await expect(details).toContainText("iOS 18.2 simulator · This computer");
      await details.getByRole("button", { name: "Cancel" }).click();

      await composer.getByRole("button", { name: "Send", exact: true }).click();
      const transcript = page.getByTestId("transcript-pane");
      const sentDevice = transcript.getByRole("button", { name: "iPhone 16 Pro", exact: true });
      const sentLogs = transcript.getByRole("button", { name: "Logs (4)", exact: true });
      await expect(sentDevice).toBeVisible();
      await expect(sentLogs).toBeVisible();
      await expect(transcript).not.toContainText("UNTRUSTED RUNTIME LOG DATA");
      await transcript.screenshot({ path: `${directory}/sent-${theme}-${width}.png` });
      await sentLogs.click();
      await expect(page.getByRole("dialog", { name: "Logs (4)" })).toContainText(
        "Failed to load /api/orders",
      );
    }
  }
});

test("file comments stay compact and retain details through draft and send", async ({ page }) => {
  const directory = "temp/verification/file-comments";
  await mkdir(directory, { recursive: true });
  for (const theme of ["dark", "light"]) {
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 700 });
      await page.goto(`/tests/browser/chat/chat-citations.html?theme=${theme}&fileComment`, {
        waitUntil: "domcontentloaded",
      });
      await page.getByRole("button", { name: "Comment on line 149" }).click();
      const original = page.getByRole("textbox", { name: "Comment", exact: true });
      await original.fill("Keep the original behavior.");
      await page.getByRole("button", { name: "Add to chat", exact: true }).click();

      const composer = page.getByTestId("composer-pane");
      const pill = composer.locator('[data-inline-reference="file-comment"]');
      await expect(pill).toHaveText("claudeText.ts L149");
      // The comment's row stays above the draft while its chip sits in the text.
      const row = composer.getByRole("group", { name: "Quoted reply" });
      await expect(row).toHaveCount(1);
      await expect(row.getByText("Keep the original behavior.")).toBeVisible();
      await composer.screenshot({ path: `${directory}/draft-${theme}-${width}.png` });
      await page.evaluate(() => window.__chatCitationFixture.remount());
      await pill.click();
      const details = page.getByRole("dialog", { name: "Edit citation comment" });
      await expect(details.getByText("G:/Working Copy/src/claudeText.ts")).toBeVisible();
      await expect(details.getByText("await startTurn();")).toBeVisible();
      await expect(details.getByRole("textbox")).toHaveValue("Keep the original behavior.");
      await details.getByRole("textbox").fill("Keep the original behavior on retry.");
      await page.getByText("Isolated component fixture").click();
      await expect(details.getByRole("textbox")).toHaveValue(
        "Keep the original behavior on retry.",
      );
      await details.getByRole("button", { name: "Save comment" }).click();

      await composer.getByRole("button", { name: "Send", exact: true }).click();
      const transcript = page.getByTestId("transcript-pane");
      const sent = transcript.getByRole("button", { name: "claudeText.ts L149", exact: true });
      await expect(sent).toHaveCount(1);
      await sent.screenshot({ path: `${directory}/sent-${theme}-${width}.png` });
      await sent.click();
      const sentDetails = page.getByRole("dialog", { name: "claudeText.ts L149" });
      await expect(sentDetails.getByText("Keep the original behavior on retry.")).toBeVisible();
    }
  }
});

test("a file comment chip cuts, pastes and deletes with its comment in the inline editor", async ({
  page,
}) => {
  await page.goto("/tests/browser/chat/chat-citations.html?fileComment", {
    waitUntil: "domcontentloaded",
  });
  await page.getByRole("button", { name: "Comment on line 149" }).click();
  await page
    .getByRole("textbox", { name: "Comment", exact: true })
    .fill("Keep the original behavior.");
  await page.getByRole("button", { name: "Add to chat", exact: true }).click();
  const composer = page.getByTestId("composer-pane");
  const pill = composer.locator('[data-inline-reference="file-comment"]');
  const row = composer.getByRole("group", { name: "Quoted reply" });
  await expect(pill).toHaveCount(1);
  await expect(row).toHaveCount(1);

  // The chip is the inline editor's widget, so these are the app's real edit paths.
  const editor = composer.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+x");
  await expect(pill).toHaveCount(0);
  await expect(row).toHaveCount(0);

  await page.keyboard.press("Control+v");
  await expect(pill).toHaveCount(1);
  await expect(row).toHaveCount(1);
  await expect(row.getByText("Keep the original behavior.")).toBeVisible();

  // The paste is one undo step of its own.
  await page.keyboard.press("Control+z");
  await expect(pill).toHaveCount(0);
  await expect(row).toHaveCount(0);
  await page.keyboard.press("Control+y");
  await expect(pill).toHaveCount(1);
  await expect(row).toHaveCount(1);
  await expect(row.getByText("Keep the original behavior.")).toBeVisible();

  // Backspace from the end reaches the chip, whichever field (inline editor or
  // native textarea) holds the restored draft.
  // The draft moves between the two fields, and a key pressed meanwhile is lost: press, then look.
  await expect
    .poll(
      async () => {
        await page.keyboard.press("Control+End");
        await page.keyboard.press("Backspace");
        return row.count();
      },
      { intervals: [250] },
    )
    .toBe(0);
  await expect(pill).toHaveCount(0);
  // The draft's own field keeps the prose and no dangling token.
  await expect(composer.locator("textarea.composer-field")).toHaveValue(
    /^Keep my existing draft\.\s*$/,
  );

  // Undo brings the chip back together with its comment; redo takes both out again.
  await page.keyboard.press("Control+z");
  await expect(pill).toHaveCount(1);
  await expect(row).toHaveCount(1);
  await expect(row.getByText("Keep the original behavior.")).toBeVisible();
  await page.keyboard.press("Control+y");
  await expect(pill).toHaveCount(0);
  await expect(row).toHaveCount(0);
});

for (const trailing of [0, 2]) {
  test(`undo binds each chip to its own comment after ${trailing} more deletions`, async ({
    page,
  }) => {
    await page.goto("/tests/browser/chat/chat-citations.html?fileComment", {
      waitUntil: "domcontentloaded",
    });
    const composer = page.getByTestId("composer-pane");
    const pills = composer.locator('[data-inline-reference="file-comment"]');
    const rows = composer.getByRole("button", { name: "Remove citation", exact: true });
    for (const [index, comment] of ["First comment", "Second comment"].entries()) {
      await page.getByRole("button", { name: "Comment on line 149" }).click();
      await page.getByRole("textbox", { name: "Comment", exact: true }).fill(comment);
      await page.getByRole("button", { name: "Add to chat", exact: true }).click();
      await expect(pills).toHaveCount(index + 1);
    }
    const field = composer.locator("textarea.composer-field");
    await expect(field).toHaveValue("Keep my existing draft. [quote1] [quote2] ");

    // Put the caret right after the first chip and delete it, then some prose.
    await composer.locator(".cm-content").focus();
    await page.keyboard.press("Control+End");
    for (let press = 0; press < 3; press++) await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Backspace");
    await expect(rows).toHaveCount(1);
    for (let press = 0; press < trailing; press++) await page.keyboard.press("Backspace");

    for (let press = 0; press < 6 && (await pills.count()) < 2; press++)
      await page.keyboard.press("Control+z");
    await expect(pills).toHaveCount(2);
    await expect(rows).toHaveCount(2);
    await expect(field).toHaveValue("Keep my existing draft. [quote1] [quote2] ");
    for (const [index, comment] of ["First comment", "Second comment"].entries()) {
      await pills.nth(index).click();
      const details = page.getByRole("dialog", { name: "Edit citation comment" });
      await expect(details.getByRole("textbox")).toHaveValue(comment);
      await page.keyboard.press("Escape");
      await expect(details).toHaveCount(0);
    }
  });
}

test("the queued message editor deletes, undoes, cuts and pastes chips with their comments", async ({
  page,
}) => {
  await page.goto("/tests/browser/chat/chat-citations.html?queuedComment", {
    waitUntil: "domcontentloaded",
  });
  const dialog = page.getByRole("dialog");
  const editor = dialog.locator(".cm-content");
  const pills = editor.locator('[data-inline-reference="file-comment"]');
  const rows = dialog.getByRole("button", { name: "Remove citation", exact: true });
  const field = dialog.locator("textarea").first();
  const original = "Fix [quote1] then [quote2] today";
  await expect(pills).toHaveCount(2);
  await expect(rows).toHaveCount(2);

  // Delete the first chip, then undo: each chip keeps its own comment.
  await editor.focus();
  await page.keyboard.press("Control+Home");
  for (let press = 0; press < 5; press++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Backspace");
  await expect(rows).toHaveCount(1);
  await expect(dialog.getByText("Second comment")).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect(field).toHaveValue(original);
  await expect(rows).toHaveCount(2);

  // Cut everything and paste it back; undo takes the paste out and redo returns it.
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+x");
  await expect(pills).toHaveCount(0);
  await expect(rows).toHaveCount(0);
  await page.keyboard.press("Control+v");
  await expect(pills).toHaveCount(2);
  await expect(rows).toHaveCount(2);
  await page.keyboard.press("Control+z");
  await expect(pills).toHaveCount(0);
  await expect(rows).toHaveCount(0);
  await page.keyboard.press("Control+y");
  await expect(pills).toHaveCount(2);
  await expect(rows).toHaveCount(2);

  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  const saved = extractChatCitations(
    await page.evaluate(() => window.fixtureSavedQueuedText ?? ""),
  );
  expect(saved.text).toBe(original);
  expect(saved.citations.map((citation) => citation.comment)).toEqual([
    "First comment",
    "Second comment",
  ]);
});

test("interrupted recovery keeps Continue on the right above a distinct composer surface", async ({
  page,
}) => {
  const directory = "temp/verification/chat-recovery-followup";
  await mkdir(directory, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["dark", "light"])
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 700 });
      await page.goto(`/tests/browser/chat/chat-citations.html?theme=${theme}&recovery`, {
        waitUntil: "domcontentloaded",
      });
      const notice = page.locator("[data-interrupted-turn]");
      const button = notice.getByRole("button", { name: "Continue", exact: true });
      // The notice itself is the polite status; Continue is a button beside the copy.
      await expect(notice).toHaveRole("status");
      await expect(button).toBeVisible();
      const b = (await button.boundingBox())!;
      const n = (await notice.boundingBox())!;
      const copy = (await notice.getByText("Interrupted", { exact: false }).first().boundingBox())!;
      expect(b.x).toBeGreaterThan(copy.x);
      expect(b.y).toBeGreaterThanOrEqual(n.y);
      expect(b.y + b.height).toBeLessThanOrEqual(n.y + n.height + 1);
      expect(b.x + b.width).toBeLessThanOrEqual(n.x + n.width + 1);
      {
        // Inside the chat pane the composer paints the shared glass fill, over the opaque composer surface fallback.
        const surface = await page.locator("[data-composer-box]").evaluate((element) => {
          const probe = document.createElement("div");
          probe.style.background = "var(--ui-chat-glass-fill, var(--ui-composer-surface))";
          element.parentElement!.append(probe);
          const expected = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return { background: getComputedStyle(element).backgroundColor, expected };
        });
        expect(surface.background).toBe(surface.expected);
        expect(surface.background).not.toBe("rgba(0, 0, 0, 0)");
      }
      await page
        .getByTestId("composer-pane")
        .screenshot({ path: `${directory}/${theme}-${width}.png` });
      await button.click();
      await expect(notice).toBeHidden();
      await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
        "Keep my existing draft.",
      );
    }
});
const quote =
  "Seçilen metni kaynak mesajıyla birlikte alıntı olarak ekleyelim. Yorumun da bu alıntıya bağlı kalsın.";

test.beforeEach(async ({ page }) => {
  // Settings defaults are independent of the conversation's provider.
  await page.addInitScript(() =>
    localStorage.setItem(
      "bycoda.lastModel",
      JSON.stringify({
        harness: "claude",
        model: "claude:sonnet-5",
      }),
    ),
  );
});

async function selectReply(page: Page, blockId = "citation-assistant") {
  const source = page.locator(`[data-selectable-agent-response="${blockId}"]`).first();
  await expect(source).toBeVisible();
  await source.evaluate((element) => {
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await expect(page.getByRole("toolbar", { name: "Selected text actions" })).toBeVisible();
  return source;
}

async function addCitation(page: Page, comment = "Bunu daha kompakt hale getirelim.") {
  await selectReply(page);
  await page.getByRole("button", { name: "Cite", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add citation", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Comment", { exact: true }).fill(comment);
  await dialog.getByRole("button", { name: "Add to chat", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("group", { name: "Quoted reply", exact: true })).toBeVisible();
}

for (const { theme, width } of themeByWidth([1280, 800], "dark")) {
  test(`selection, citation and applied translation: ${theme} ${width}`, async ({ page }) => {
    await mkdir(captures, { recursive: true });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/chat/chat-citations.html?theme=${theme}`, {
      waitUntil: "domcontentloaded",
    });
    await page.addStyleTag({
      content:
        "main { background-image: radial-gradient(ellipse at 70% 16%, var(--ui-tone-info-subtle), transparent 65%); }",
    });
    const prompt = page.getByRole("textbox", { name: "Message", exact: true });
    await expect(prompt).toHaveValue("Keep my existing draft.");
    // Once references render inline, the role-textbox is the inline editor; the plain-text draft lives in the field.
    const draft = page.locator("[data-composer] textarea");

    await selectReply(page, "citation-user");
    await expect(page.getByRole("button", { name: "Reprompt", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    const source = await selectReply(page);
    const menu = page.getByRole("toolbar", { name: "Selected text actions" });
    const glass = page.locator(".popover-backdrop:has(+ [data-selection-menu])");
    await expect(glass).toHaveCSS("backdrop-filter", /blur\(/);
    await expect(menu).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await page.evaluate(() =>
      document.documentElement.setAttribute("data-performance-no-blur", ""),
    );
    await expect(glass).toHaveCSS("backdrop-filter", "none");
    await page.evaluate(() => document.documentElement.removeAttribute("data-performance-no-blur"));
    await expect(menu.getByRole("button", { name: "Reprompt", exact: true })).toHaveCount(0);
    await expect(menu.getByRole("button", { name: "Copy", exact: true })).toBeVisible();
    const sourceBox = await source.boundingBox();
    const menuBox = await menu.boundingBox();
    expect(sourceBox).not.toBeNull();
    expect(menuBox).not.toBeNull();
    // Cite, Copy, Translate and Note each show a short label beside their icon on one compact row.
    expect(menuBox!.width).toBeLessThan(380);
    expect(menuBox!.x).toBeGreaterThanOrEqual(0);
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(width);
    expect(
      Math.min(
        Math.abs(menuBox!.y + menuBox!.height - sourceBox!.y),
        Math.abs(menuBox!.y - sourceBox!.y - sourceBox!.height),
      ),
    ).toBeLessThan(100);
    await page.screenshot({ path: `${captures}/${theme}-${width}-selection.png` });

    await menu.getByRole("button", { name: "Cite", exact: true }).click();
    const comment = page.getByRole("dialog", { name: "Add citation", exact: true });
    await expect(comment).toBeVisible();
    await expect(page.locator(".popover-backdrop:has(+ [data-citation-comment])")).toHaveCSS(
      "backdrop-filter",
      /blur\(/,
    );
    await comment.getByLabel("Comment", { exact: true }).fill("Bunu daha kompakt hale getirelim.");
    await page.screenshot({ path: `${captures}/${theme}-${width}-comment.png` });
    await comment.getByRole("button", { name: "Add to chat", exact: true }).click();
    // The quote lands as an inline token the sentence can refer to, like `[image1]`.
    await expect(draft).toHaveValue("Keep my existing draft. [quote1] ");
    const composer = page.getByTestId("composer-pane");
    // The `[quote1]` source stays in the plain-text field; the inline editor shows it as a `quote1` reference.
    await expect(
      composer.locator('[data-composer-inline-input] [data-inline-reference="quote"]'),
    ).toHaveText("quote1");
    const chip = composer.getByRole("button", {
      name: "Bunu daha kompakt hale getirelim.",
      exact: true,
    });
    await expect(chip).toBeVisible();
    await chip.hover();
    await expect
      .poll(() => page.evaluate(() => CSS.highlights?.has("bycoda-chat-citation")))
      .toBe(true);
    await chip.click();
    await expect(
      composer.getByText("Source changed or unavailable. The saved quote is preserved.", {
        exact: true,
      }),
    ).toHaveCount(0);
    await composer.getByRole("button", { name: "Copy quote", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.fixtureCopiedText)).toBe(quote);
    await page.screenshot({ path: `${captures}/${theme}-${width}-composer.png` });
    await expect
      .poll(() => page.evaluate(() => window.__chatCitationFixture.draft()))
      .toContain("bycoda-citation:");
    await page.evaluate(() => window.__chatCitationFixture.remount());
    await expect(chip).toBeVisible();
    await expect(draft).toHaveValue("Keep my existing draft. [quote1] ");
    await composer.getByRole("button", { name: "Edit citation comment", exact: true }).click();
    const edit = page.getByRole("dialog", { name: "Edit citation comment", exact: true });
    await edit
      .getByLabel("Comment (optional)", { exact: true })
      .fill("Keep this unfinished comment.");
    await prompt.click();
    await expect(edit).toBeHidden();
    await composer.getByRole("button", { name: "Edit citation comment", exact: true }).click();
    await expect(edit.getByLabel("Comment (optional)", { exact: true })).toHaveValue(
      "Keep this unfinished comment.",
    );
    await edit.getByLabel("Comment (optional)", { exact: true }).fill("Keep the source reference.");
    await edit.getByRole("button", { name: "Save comment", exact: true }).click();
    await expect(
      composer.getByRole("button", { name: "Keep the source reference.", exact: true }),
    ).toBeVisible();
    await composer.getByRole("button", { name: "Remove citation", exact: true }).click();
    await expect(composer.getByRole("group", { name: "Quoted reply" })).toHaveCount(0);
    // Removing the last token also takes the space its insertion added.
    await expect(draft).toHaveValue("Keep my existing draft.");

    await selectReply(page);
    await page.getByRole("button", { name: "Translate", exact: true }).click();
    const translation = page.getByRole("dialog", { name: "Translate to English", exact: true });
    await expect(
      translation.getByRole("button", { name: "Add to chat", exact: true }),
    ).toBeEnabled();
    await page.screenshot({ path: `${captures}/${theme}-${width}-translation-dialog.png` });
    await translation.getByRole("button", { name: "Add to chat", exact: true }).click();
    await expect(translation).toBeHidden();
    await expect(draft).toHaveValue(/Translated fixture text|Keep my existing draft/);
  });
}

for (const { theme, width } of themeByWidth([1280, 800], "dark")) {
  test(`compact citation preview preserves full text: ${theme} ${width}`, async ({ page }) => {
    const directory = "temp/verification/citation-preview-2026-11-04";
    await mkdir(directory, { recursive: true });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/chat/chat-citations.html?theme=${theme}`);
    await addCitation(page, "");
    const composer = page.getByTestId("composer-pane");
    const reference = composer.getByRole("button", { name: quote, exact: true });
    await expect(reference).toHaveText("quote1Seçilen metni kaynak mesajıyla birlikte alıntı…");
    await composer.getByRole("button", { name: "Copy quote", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.fixtureCopiedText)).toBe(quote);
    await composer.screenshot({ path: `${directory}/${theme}-${width}-quote.png` });

    await composer.getByRole("button", { name: "Edit citation comment", exact: true }).click();
    const edit = page.getByRole("dialog", { name: "Edit citation comment", exact: true });
    await expect(edit.locator("blockquote")).toHaveText(quote);
    const longComment = "W".repeat(240);
    await edit.getByLabel("Comment (optional)", { exact: true }).fill(longComment);
    await edit.getByRole("button", { name: "Save comment", exact: true }).click();
    const longReference = composer.getByRole("button", { name: longComment, exact: true });
    await expect(longReference).toHaveText("quote1" + "W".repeat(79) + "…");
    const row = longReference.locator("..");
    expect(
      await row.evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(1);
    const rowBox = (await row.boundingBox())!;
    const copyBox = (await composer
      .getByRole("button", { name: "Copy quote", exact: true })
      .boundingBox())!;
    expect(copyBox.x).toBeGreaterThanOrEqual(rowBox.x);
    expect(copyBox.x + copyBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
    await composer.screenshot({ path: `${directory}/${theme}-${width}-long-comment.png` });
    await composer.getByRole("button", { name: "Send", exact: true }).click();
    const sent = page.locator(".user-message-bubble").filter({
      has: page.locator('[data-selectable-agent-response="citation-sent"]'),
    });
    const sentReference = sent.getByRole("button", { name: longComment, exact: true });
    await expect(sentReference).toHaveText("quote1" + "W".repeat(79) + "…");
    await expect(
      sent.getByRole("button", { name: `quote1: ${longComment}`, exact: true }),
    ).toHaveText("[quote1]");
    await sent.getByRole("button", { name: "Quoted reply", exact: true }).click();
    await expect(page.locator("blockquote")).toHaveText(quote);
    await expect(page.getByText(longComment, { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await sent.screenshot({ path: `${directory}/${theme}-${width}-sent.png` });
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`Reply quotes the answer once as a removable reference that jumps to it: ${theme} ${width}`, async ({
    page,
  }) => {
    const directory = "temp/verification/answer-reply";
    await mkdir(directory, { recursive: true });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/chat/chat-citations.html?theme=${theme}`, {
      waitUntil: "domcontentloaded",
    });
    const draft = page.locator("[data-composer] textarea");
    await expect(draft).toHaveValue("Keep my existing draft.");
    const answer = page.locator("[data-transcript-turn]").filter({
      has: page.locator('[data-selectable-agent-response="citation-assistant"]'),
    });
    await answer.locator('[data-selectable-agent-response="citation-assistant"]').hover();
    const actions = answer.getByRole("toolbar", { name: "Message actions", exact: true });
    // Copy and Reply sit side by side; this fixture has no secondary actions, so no More.
    const items = actions.locator("[data-fbg-item]");
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toHaveAccessibleName("Copy response");
    await expect(items.nth(1)).toHaveAccessibleName("Reply to this answer");
    const reply = actions.getByRole("button", { name: "Reply to this answer", exact: true });
    await actions.screenshot({ path: `${directory}/${theme}-${width}-actions.png` });
    await reply.click();

    // The existing draft stays; the answer arrives as one compact token, not pasted text.
    await expect(draft).toHaveValue("Keep my existing draft. [quote1] ");
    const composer = page.getByTestId("composer-pane");
    const quoted = composer.getByRole("group", { name: "Quoted reply" });
    await expect(quoted).toHaveCount(1);
    await expect(composer.getByRole("button", { name: quote, exact: true })).toHaveText(
      "quote1Seçilen metni kaynak mesajıyla birlikte alıntı…",
    );
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeFocused();
    await composer.screenshot({ path: `${directory}/${theme}-${width}-draft.png` });

    // A second Reply to the same answer adds nothing.
    await answer.locator('[data-selectable-agent-response="citation-assistant"]').hover();
    await reply.click();
    await expect(draft).toHaveValue("Keep my existing draft. [quote1] ");
    await expect(quoted).toHaveCount(1);
    await expect
      .poll(() =>
        page.evaluate(() => window.__chatCitationFixture.draft().split("bycoda-citation:").length),
      )
      .toBe(2);

    // The reference still points at the exact answer, then removes cleanly.
    const reference = composer.getByRole("button", { name: quote, exact: true });
    await reference.hover();
    await expect
      .poll(() => page.evaluate(() => CSS.highlights?.has("bycoda-chat-citation")))
      .toBe(true);
    await reference.click();
    await expect(
      composer.getByText("Source changed or unavailable. The saved quote is preserved.", {
        exact: true,
      }),
    ).toHaveCount(0);
    await composer.getByRole("button", { name: "Remove citation", exact: true }).click();
    await expect(quoted).toHaveCount(0);
    await expect(draft).toHaveValue("Keep my existing draft.");
  });
}

test("citation submit retains exact quote and comment, changed source remains readable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/tests/browser/chat/chat-citations.html", { waitUntil: "domcontentloaded" });
  await addCitation(page, "Focus on this specific sentence.");
  await page.evaluate(() => window.__chatCitationFixture.changeSource());
  const composer = page.getByTestId("composer-pane");
  await page.evaluate(() => {
    window.fixtureClipboardFailure = true;
  });
  await composer.getByRole("button", { name: "Copy quote", exact: true }).click();
  const failedCopy = composer.getByRole("button", { name: "Copy failed. Try again.", exact: true });
  await expect(failedCopy).toHaveAttribute("data-copy-state", "failed");
  await expect(
    composer.getByRole("button", { name: "Focus on this specific sentence.", exact: true }),
  ).toBeVisible();
  await page.evaluate(() => {
    window.fixtureClipboardFailure = false;
  });
  await composer
    .getByRole("button", { name: "Focus on this specific sentence.", exact: true })
    .click();
  await expect(
    composer.getByText("Source changed or unavailable. The saved quote is preserved.", {
      exact: true,
    }),
  ).toBeVisible();
  await failedCopy.click();
  await expect.poll(() => page.evaluate(() => window.fixtureCopiedText)).toBe(quote);
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.__chatCitationFixture.submitted()))
    .toContain("bycoda-citation:");
  await expect(page.locator('[data-selectable-agent-response="citation-sent"]')).toContainText(
    "Keep my existing draft.",
  );
  await expect(page.locator('[data-selectable-agent-response="citation-sent"]')).not.toContainText(
    "bycoda-citation:",
  );
});
// Neither theme nor width changes this flow: one run at the default width.
for (const { theme, width } of themeByWidth([1280])) {
  test(`handoff shared card ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/chat/chat-citations.html?theme=${theme}&handoff`);
    const card = page.locator("[data-handoff-card]");
    await expect(card.locator('[data-variant="card"]')).toBeVisible();
    await expect(card).toContainText("Continue reviewing the shared controls");
    await mkdir("temp/verification/component-inventory-skills", { recursive: true });
    await page.screenshot({
      path: `temp/verification/component-inventory-skills/handoff-${theme}-${width}.png`,
    });
    await card.getByRole("button", { name: "Remove handoff", exact: true }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
      "Keep my existing draft.",
    );
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`inbox item in the composer, queue and sent message ${theme} ${width}`, async ({ page }) => {
    const directory = "temp/verification/inbox-card";
    await mkdir(directory, { recursive: true });
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/chat/chat-citations.html?theme=${theme}&inboxCard`);
    const composer = page.getByTestId("composer-pane");
    const card = composer.locator("[data-inbox-card]");
    await expect(card).toContainText("Shop filters reset on reload");
    await expect(composer.getByText("#43 Shop search is slow")).toBeVisible();
    await page.screenshot({ path: `${directory}/draft-${theme}-${width}.png` });

    await page.getByRole("textbox", { name: "Message", exact: true }).fill("Start here");
    await composer.getByRole("button", { name: "Send", exact: true }).click();
    await expect(card).toHaveCount(0);
    // The item travels as its own card: its text is never part of what the owner typed.
    expect(await page.evaluate(() => window.__chatCitationFixture.submitted())).toBe("Start here");
    const sent = page.getByTestId("transcript-pane").locator("[data-inbox-card]");
    await expect(sent).toContainText("Shop filters reset on reload");
    await expect(sent.getByRole("button", { name: "Remove Issue #42" })).toHaveCount(0);
    await expect(page.getByText("Run /deploy")).toHaveCount(0);
    await page.screenshot({ path: `${directory}/sent-${theme}-${width}.png` });
  });
}

// Neither theme nor width changes this flow: one run at the default width.
for (const { theme, width } of themeByWidth([1280])) {
  test(`inbox item removal keeps the draft ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/tests/browser/chat/chat-citations.html?theme=${theme}&inboxCard`);
    const card = page.getByTestId("composer-pane").locator("[data-inbox-card]");
    // Remove shows while the pointer is over the card.
    const remove = card.getByRole("button", { name: "Remove Issue #42" });
    await card.hover();
    await expect(remove).toBeVisible();
    await remove.click();
    await expect(card).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
      "Keep my existing draft.",
    );
  });
}

// Neither theme nor width changes this flow: one run at the default width.
for (const { theme, width } of themeByWidth([1280]))
  test(`citation token available and unavailable ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/chat/chat-citations.html?theme=${theme}&tokenSurface`);
    const button = page.getByRole("button", { name: "quote1: Fixture citation" });
    const token = button.locator("[data-surface-tone]");
    await expect(token).toHaveAttribute("data-surface-tone", "accent");
    await expect(token).toHaveAttribute("data-surface-ring", "tone-accent");
    await page.screenshot({
      animations: "disabled",
      path: `temp/verification/feature-controls/citation-available-${theme}-${width}.png`,
    });
    await button.click();
    await expect(token).toHaveAttribute("data-surface-tone", "neutral");
    await expect(token).toHaveAttribute("data-surface-ring", "tone-neutral");
    await page.screenshot({
      animations: "disabled",
      path: `temp/verification/feature-controls/citation-unavailable-${theme}-${width}.png`,
    });
  });
