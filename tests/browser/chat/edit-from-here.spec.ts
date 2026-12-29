import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { themeByWidth } from "../support/uiLayoutAssertions";

const prompt = "Inspect the attached report and improve the result.";
const message = (page: Page) => page.locator('[data-prompt-anchor="edit-message"]');
const dialog = (page: Page) => page.getByRole("dialog", { name: "Edit from here?", exact: true });
const fixture = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          editFixture: {
            calls: Array<{ command: string; args: Record<string, unknown> }>;
            events: { rewinds: number; sends: number };
          };
        }
      ).editFixture,
  );
async function open(page: Page, query = "") {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/tests/browser/chat/edit-from-here.html?${query}`);
  const edit = message(page).getByRole("button", { name: "Edit from here", exact: true });
  await edit.focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toHaveAccessibleDescription(
    "The chat returns to before this message. Your prompt returns to the composer.",
  );
}
async function revertFiles(page: Page) {
  await dialog(page).getByRole("switch", { name: "Also revert file changes" }).click();
}
async function confirm(page: Page) {
  await dialog(page).getByRole("button", { name: "Edit from here", exact: true }).click();
}
async function restored(page: Page) {
  await expect(dialog(page)).toHaveCount(0);
  await expect(message(page)).toHaveCount(0);
  await expect(page.locator('[data-prompt-anchor="later-user"]')).toHaveCount(0);
  await expect(page.locator('[data-prompt-anchor="first"]')).toBeVisible();
  const composer = page.locator("textarea");
  await expect(composer).toHaveValue(prompt);
  await expect(composer).toBeFocused();
  expect(
    await composer.evaluate((field) => ({ start: field.selectionStart, end: field.selectionEnd })),
  ).toEqual({ start: prompt.length, end: prompt.length });
  await page
    .locator("[data-composer] [data-attachment-chip]")
    .filter({ hasText: "report.csv" })
    .click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Remove report.csv", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  expect((await fixture(page)).events).toEqual({ rewinds: 1, sends: 0 });
}

for (const worktree of [false, true]) {
  test(`keep changes restores prompt and attachments in ${worktree ? "worktree" : "current checkout"}`, async ({
    page,
  }) => {
    await open(page, worktree ? "worktree" : "");
    await expect(
      dialog(page).getByRole("switch", { name: "Also revert file changes" }),
    ).not.toBeChecked();
    await dialog(page).getByRole("button", { name: "Edit from here", exact: true }).click();
    await restored(page);
    expect((await fixture(page)).calls.map((call) => call.command)).toEqual([
      "sessions.files.revertPlan",
    ]);
  });
}

test("revert files reports reverted paths and protected conflicts before restoring draft", async ({
  page,
}) => {
  await open(page, "conflicts&worktree");
  await revertFiles(page);
  await expect(dialog(page)).toContainText("src/shared.ts: Changed by another session");
  await confirm(page);
  await restored(page);
  await expect(page.getByText("src/answer.ts", { exact: false })).toBeVisible();
  await expect(page.getByText("src/new-file.ts", { exact: false })).toBeVisible();
  await expect(page.getByText("src/shared.ts", { exact: false })).toBeVisible();
  await expect(page.getByText("Changed by another session", { exact: false })).toBeVisible();
  await expect(page.locator("[data-session-files-revert-result]")).toContainText(
    "Reverted files: 2",
  );
  await expect(page.locator("[data-session-files-revert-result]")).toContainText(
    "Skipped files: 1",
  );
  await expect(page.locator("[data-session-files-revert-result]")).toBeInViewport();
  await page.screenshot({
    path: "temp/verification/v94w2/file-result.png",
    animations: "disabled",
  });
  const calls = (await fixture(page)).calls;
  expect(calls.map((call) => call.command)).toEqual([
    "sessions.files.revertPlan",
    "sessions.files.revert",
  ]);
  expect(calls[1].args).toEqual({
    sessionId: "edit-session",
    userBlockId: "edit-message",
    planToken: "fixture-plan",
  });
});

test("unavailable history disables file revert with its reason and permits keep changes", async ({
  page,
}) => {
  await open(page, "unavailable");
  await expect(
    dialog(page).getByRole("switch", { name: "Also revert file changes" }),
  ).toBeDisabled();
  await expect(dialog(page)).toContainText("File history for this older message is unavailable.");
  await confirm(page);
  await restored(page);
});

test("rejected preview disables file revert without a premature rewind alert and permits keep changes", async ({
  page,
}) => {
  await open(page, "rejectPlan");
  await expect(
    dialog(page).getByRole("switch", { name: "Also revert file changes" }),
  ).toBeDisabled();
  await expect(dialog(page)).toContainText("File history service rejected the preview.");
  await expect(dialog(page).getByRole("alert")).toHaveCount(0);
  await confirm(page);
  await restored(page);
});

test("file error remains inline and retry restores the conversation once", async ({ page }) => {
  await open(page, "failRevert");
  await revertFiles(page);
  await confirm(page);
  await expect(dialog(page).getByRole("alert")).toContainText("Couldn’t rewind");
  await dialog(page).getByRole("button", { name: "Details: Couldn’t rewind", exact: true }).click();
  await expect(page.getByText("File restoration failed")).toBeVisible();
  await expect(message(page)).toBeVisible();
  expect((await fixture(page)).events.rewinds).toBe(0);
  await confirm(page);
  await restored(page);
});

test("pending state stays inside the clicked button and prevents duplicates", async ({ page }) => {
  await open(page, "slowRevert");
  await revertFiles(page);
  await confirm(page);
  await expect(
    dialog(page).getByRole("button", { name: "Reverting files…", exact: true }),
  ).toHaveAttribute("aria-busy", "true");
  await expect(dialog(page).getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
  await page.evaluate(() =>
    (
      window as unknown as { editFixture: { releaseRevert: () => void } }
    ).editFixture.releaseRevert(),
  );
  await restored(page);
  expect(
    (await fixture(page)).calls.filter((call) => call.command === "sessions.files.revert"),
  ).toHaveLength(1);
});

test("conversation retry preserves successful file restoration and does not apply it twice", async ({
  page,
}) => {
  await open(page, "failConversation&conflicts");
  await revertFiles(page);
  await confirm(page);
  await expect(dialog(page).getByRole("alert")).toContainText("Couldn’t rewind");
  await dialog(page).getByRole("button", { name: "Details: Couldn’t rewind", exact: true }).click();
  await expect(
    page.getByText(
      "Files were reverted, but the conversation could not be rewound. Retry to finish editing this message.",
    ),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(message(page)).toBeVisible();
  expect(
    (await fixture(page)).calls.filter((call) => call.command === "sessions.files.revert"),
  ).toHaveLength(1);
  await confirm(page);
  await restored(page);
  expect(
    (await fixture(page)).calls.filter((call) => call.command === "sessions.files.revert"),
  ).toHaveLength(1);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { editFixture: { conversationAttempts: string[] } }).editFixture
          .conversationAttempts,
    ),
  ).toEqual(["edit-message", "edit-message"]);
});

test("changed transcript during file revert reports stale conversation instead of retry and allows Cancel", async ({
  page,
}) => {
  await open(page, "slowRevert");
  await revertFiles(page);
  await confirm(page);
  await expect(
    dialog(page).getByRole("button", { name: "Reverting files…", exact: true }),
  ).toHaveAttribute("aria-busy", "true");
  await page.evaluate(() => {
    (
      window as unknown as {
        editFixture: { mutateTranscript: () => void };
      }
    ).editFixture.mutateTranscript();
  });
  await expect(page.getByText("A newer reply arrived during revert.")).toBeVisible();
  await page.evaluate(() => {
    (
      window as unknown as {
        editFixture: { releaseRevert: () => void };
      }
    ).editFixture.releaseRevert();
  });
  await expect(dialog(page).getByRole("alert")).toContainText("Couldn’t rewind");
  await dialog(page).getByRole("button", { name: "Details: Couldn’t rewind", exact: true }).click();
  await expect(
    page.getByText(
      "Files were reverted, but this conversation changed. Cancel and review the conversation before trying again.",
    ),
  ).toBeVisible();
  await expect(page.getByText("Retry to finish editing this message.")).toHaveCount(0);
  expect(
    (await fixture(page)).calls.filter((call) => call.command === "sessions.files.revert"),
  ).toHaveLength(1);
  expect((await fixture(page)).events.rewinds).toBe(0);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { editFixture: { conversationAttempts: string[] } }).editFixture
          .conversationAttempts,
    ),
  ).toEqual([]);
  await page.keyboard.press("Escape");
  await dialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(message(page)).toBeVisible();
  await expect(page.getByText("A newer reply arrived during revert.")).toBeVisible();
});

test("Cancel preserves conversation and composer", async ({ page }) => {
  await page.goto("/tests/browser/chat/edit-from-here.html");
  await page.locator("textarea").fill("Keep this draft");
  await message(page).getByRole("button", { name: "Edit from here", exact: true }).focus();
  await page.keyboard.press("Enter");
  await dialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(message(page)).toBeVisible();
  await expect(page.locator("textarea")).toHaveValue("Keep this draft");
  expect((await fixture(page)).events.rewinds).toBe(0);
});

test("touch keeps Edit from here visible without hover", async ({ browser }) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await page.goto("http://127.0.0.1:1549/tests/browser/chat/edit-from-here.html");
  const edit = message(page).getByRole("button", { name: "Edit from here", exact: true });
  await expect(edit).toBeVisible();
  expect(
    await edit.evaluate(
      (button) => getComputedStyle(button.closest(".user-message-actions")!).opacity,
    ),
  ).toBe("1");
  await edit.tap();
  await expect(dialog(page)).toBeVisible();
  await context.close();
});

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`action and dialog screenshots ${width}px ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/chat/edit-from-here.html?conflicts&${theme === "light" ? "light" : ""}`,
    );
    await mkdir("temp/verification/v94w2", { recursive: true });
    const edit = message(page).getByRole("button", { name: "Edit from here", exact: true });
    await edit.focus();
    await expect(edit).toBeFocused();
    await page.screenshot({
      path: `temp/verification/v94w2/action-${width}-${theme}.png`,
      animations: "disabled",
    });
    await page.keyboard.press("Enter");
    await expect(
      dialog(page).getByRole("switch", { name: "Also revert file changes" }),
    ).not.toBeChecked();
    await page.screenshot({
      path: `temp/verification/v94w2/dialog-${width}-${theme}.png`,
      animations: "disabled",
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
}

for (const history of [false, true]) {
  test(`a saved draft is in the composer${history ? " after earlier turns" : ""}`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 800]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(
          `/tests/browser/chat/edit-from-here.html?saved-draft${history ? "&history" : ""}${theme === "light" ? "&light" : ""}`,
        );
        const composer = page.locator("textarea");
        await expect(composer).toHaveValue("[image1] explain this screen");
        await expect(page.locator('[data-prompt-anchor="saved-draft"]')).toHaveCount(0);
        await page
          .locator('[data-composer] [data-attachment-chip][data-attachment-kind="image"]')
          .getByRole("button", { name: "Open image.png full screen", exact: true })
          .press("Shift+F10");
        await expect(page.getByRole("menuitem", { name: "Remove image.png" })).toBeVisible();
        await page.keyboard.press("Escape");
        if (history) await expect(page.locator('[data-prompt-anchor="first"]')).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.screenshot({
          path: info.outputPath(
            `saved-draft-${history ? "history" : "only"}-${width}-${theme}.png`,
          ),
        });
        expect((await fixture(page)).events.sends).toBe(0);
      }
    }
  });
}

test("names the cards that do not return", async ({ page }) => {
  await open(page, "card");
  await expect(dialog(page)).toContainText("These do not return to the composer:");
  await expect(dialog(page)).toContainText("Opening hours");
});
