import { expect, test, type Page } from "@playwright/test";

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    test(`markdown mode caller visual ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/tests/browser/files/file-save.html");
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await expect(page.getByRole("tab", { name: "Preview", exact: true })).toBeVisible();
      await page.screenshot({
        path: `temp/verification/sessions-callers/markdown-preview-${theme}-${width}.png`,
      });
      await page.getByRole("tab", { name: "Source", exact: true }).click();
      await expect(page.locator(".cm-content")).toBeVisible();
      await page.screenshot({
        path: `temp/verification/sessions-callers/markdown-source-${theme}-${width}.png`,
      });
    });

/** Save state sits beside Save in the toolbar row: the view shell for Markdown, the header for plain files. */
const saveStatus = (page: Page) => page.locator("[role=status]:not([aria-label])");

test("Ctrl+S distinguishes a saved source from a failed format without claiming failed disk writes were saved", async ({
  page,
}, info) => {
  await page.goto("/tests/browser/files/file-save.html?format-error");
  await page.getByRole("tab", { name: "Source", exact: true }).click();
  const editor = page.locator(".cm-content:visible");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("Saved unformatted source");
  await page.keyboard.press("Control+s");
  await expect(page.getByLabel("Disk writes")).toContainText("1: ");
  const warning = page.getByRole("alert");
  // The plain message stays in the row; the raw cause sits behind Details.
  await expect(warning).toContainText("Saved, but formatting failed.");
  await warning.getByRole("button", { name: /^Details/ }).click();
  await expect(page.getByRole("dialog", { name: /^Details/ })).toContainText(
    "NATIVE_DELIVERY_CAPACITY",
  );
  await page.keyboard.press("Escape");
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 800 });
    for (const light of [false, true]) {
      await page.evaluate((value) => {
        (
          window as unknown as { fileSaveFixture: { setTheme(light: boolean): void } }
        ).fileSaveFixture.setTheme(value);
      }, light);
      await page.screenshot({
        path: info.outputPath(`format-save-${width}-${light ? "light" : "dark"}.png`),
        animations: "disabled",
      });
    }
  }
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("Unsaved edit");
  await expect(warning).not.toContainText("Saved, but formatting failed");
  await page.evaluate(() => {
    (window as unknown as { fileSaveFixture: { failWrites: boolean } }).fileSaveFixture.failWrites =
      true;
  });
  await page.keyboard.press("Control+s");
  await expect(page.getByText("Saved, but formatting failed: ", { exact: false })).toHaveCount(0);
  await expect(page.getByLabel("Disk writes")).toContainText("1: ");
  // The row says the save failed; the disk-full cause sits behind Details.
  await expect(page.getByText("Save failed", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Details: Save failed/ }).click();
  await expect(page.getByRole("dialog", { name: /^Details: Save failed/ })).toContainText(
    "Disk full while saving",
  );
});

test("native draft save reporting never marks edits made during an older disk write as saved", async ({
  page,
}) => {
  await page.goto("/tests/browser/files/file-save.html?native-draft&hold-write");
  await page.getByRole("tab", { name: "Source", exact: true }).click();
  const editor = page.locator(".cm-content:visible");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("Older saved edit");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          !!(window as unknown as { fileSaveFixture: { releaseWrite: unknown } }).fileSaveFixture
            .releaseWrite,
      ),
    )
    .toBe(true);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Newer unsaved edit");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              fileSaveFixture: { nativeDraft: { payload: { text: string } } | null };
            }
          ).fileSaveFixture.nativeDraft?.payload.text,
      ),
    )
    .toContain("Newer unsaved edit");
  await page.evaluate(() => {
    const fixture = (
      window as unknown as { fileSaveFixture: { holdWrites: boolean; releaseWrite: () => void } }
    ).fileSaveFixture;
    fixture.holdWrites = false;
    fixture.releaseWrite();
  });
  await expect(page.getByLabel("Disk writes")).toContainText("1: ");
  await expect(page.getByLabel("Disk writes")).not.toContainText("Newer unsaved edit");
  await expect(page.getByRole("tab", { name: /^notes\.md(?: Unsaved changes)?$/ })).toHaveAttribute(
    "aria-description",
    /Unsaved changes/,
  );
  // The Host keeps the newer text: the older write must not clear it.
  const draftText = () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            fileSaveFixture: { nativeDraft: { payload: { text: string } } | null };
          }
        ).fileSaveFixture.nativeDraft?.payload.text ?? null,
    );
  expect(await draftText()).toContain("Newer unsaved edit");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByLabel("Disk writes")).toContainText("2: ");
  await expect(page.getByLabel("Disk writes")).toContainText("Newer unsaved edit");
  // Only the save of that text removes the draft.
  await expect.poll(draftText).toBeNull();
});

test("native draft fixture retains actual source edits and retries storage without writing the file", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/files/file-save.html?native-draft&draft-error");
  await page.getByRole("tab", { name: "Source", exact: true }).click();
  const editor = page.locator(".cm-content:visible");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("Recovery-only edit");
  await expect(page.getByRole("alert")).toContainText("Draft recovery copy could not be confirmed");
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 800 });
    for (const light of [false, true]) {
      await page.evaluate((light) => {
        (
          window as unknown as { fileSaveFixture: { setTheme: (light: boolean) => void } }
        ).fileSaveFixture.setTheme(light);
      }, light);
      await page.screenshot({
        path: info.outputPath(`draft-error-${width}-${light ? "light" : "dark"}.png`),
        animations: "disabled",
      });
    }
  }
  await expect(page.getByLabel("Disk writes")).toHaveText("0");
  await page.evaluate(() => {
    (window as unknown as { fileSaveFixture: { failDrafts: boolean } }).fileSaveFixture.failDrafts =
      false;
  });
  await page.getByRole("button", { name: "Retry draft copy", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              fileSaveFixture: { nativeDraft: { payload: { text: string } } | null };
            }
          ).fileSaveFixture.nativeDraft?.payload.text,
      ),
    )
    .toContain("Recovery-only edit");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByLabel("Disk writes")).toHaveText("0");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByLabel("Disk writes")).toContainText("1: ");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { fileSaveFixture: { draftReports: unknown[] } }).fileSaveFixture
            .draftReports.length,
      ),
    )
    .toBe(1);
});

for (const width of [1280, 800]) {
  for (const light of [false, true]) {
    test(`native draft initialization preserves disk and restores dirty text ${width} ${light ? "light" : "dark"}`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/files/file-save.html?native-draft&restore-draft${light ? "&light" : ""}`,
      );
      await expect(page.getByRole("button", { name: "Restore draft", exact: true })).toBeVisible();
      await expect(page.getByLabel("Disk writes")).toHaveText("0");
      await page.screenshot({
        path: info.outputPath(`draft-choice-${width}-${light ? "light" : "dark"}.png`),
      });
      await page.getByRole("button", { name: "Restore draft", exact: true }).click();
      await expect(page.locator(".cm-content:visible")).toContainText("Saved recovery text");
      await expect(saveStatus(page)).toContainText("Unsaved changes");
      await expect(
        page.getByRole("tab", { name: /^notes\.md(?: Unsaved changes)?$/ }),
      ).toHaveAttribute("aria-description", /Unsaved changes/);
      await expect(page.getByLabel("Disk writes")).toHaveText("0");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: info.outputPath(`draft-restored-${width}-${light ? "light" : "dark"}.png`),
      });
      // Observe a full autosave window: recovery requires a reviewed manual save.
      await page.waitForTimeout(1100);
      await expect(page.getByLabel("Disk writes")).toHaveText("0");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByLabel("Disk writes")).toContainText("1: # Recovered notes");
      await expect(saveStatus(page)).toHaveText("Saved");
    });
  }
}

test("same-name file tabs keep independent drafts and expose their full path from the keyboard", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/files/file-save.html?same-name");
  await page.getByRole("tab", { name: "Source", exact: true }).click();
  // Both tabs are named notes.md; the fixture opens /fixture/notes.md before /fixture/archive/notes.md.
  const first = page.getByRole("tab", { name: /^notes\.md/ }).nth(0);
  const second = page.getByRole("tab", { name: /^notes\.md/ }).nth(1);
  const editor = page.locator(".cm-content:visible");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("First unsaved draft");
  await first.focus();
  await page.keyboard.press("ArrowRight");
  await expect(second).toBeFocused();
  await expect(second).toHaveAttribute("aria-selected", "true");
  // Keyboard focus opens the shared tab tooltip with the full path; Escape dismisses it.
  await expect(page.getByRole("tooltip")).toContainText("/fixture/archive/notes.md");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.getByRole("tab", { name: "Source", exact: true }).click();
  await expect(editor).toContainText("Archived text");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("Second unsaved draft");
  await second.focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Copy path", exact: true }).click();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { fileSaveFixture: { copiedText: string } }).fileSaveFixture
          .copiedText,
    ),
  ).toBe("/fixture/archive/notes.md");
  await second.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(editor).toContainText("First unsaved draft");
  await expect(editor).not.toContainText("Second unsaved draft");
  await expect(first).toHaveAttribute("aria-description", /Unsaved changes/);
  await expect(second).toHaveAttribute("aria-description", /Unsaved changes/);
  await page.getByRole("button", { name: "Save", exact: true }).filter({ visible: true }).click();
  await expect(page.getByLabel("Disk writes")).toContainText("First unsaved draft");
  await expect(first).not.toHaveAttribute("aria-description", /Unsaved changes/);
  await expect(second).toHaveAttribute("aria-description", /Unsaved changes/);
  await first.focus();
  await page.keyboard.press("ArrowRight");
  await expect(editor).toContainText("Second unsaved draft");
  await page.screenshot({ path: info.outputPath("same-name-drafts-390.png") });
});

for (const light of [false, true]) {
  test(`long save failure stays readable and retry preserves the draft in ${light ? "light" : "dark"}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(`/tests/browser/files/file-save.html?save-error${light ? "&light" : ""}`);
    await page.getByRole("tab", { name: "Source", exact: true }).click();
    const editor = page.locator(".cm-content");
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("Keep my failed draft");
    const save = page.getByRole("button", { name: "Save", exact: true });
    await save.click();
    const failure = saveStatus(page);
    const message = await page.evaluate(
      () => (window as unknown as { fileSaveFixture: { error: string } }).fileSaveFixture.error,
    );
    await expect(failure).toHaveText("Save failed");
    await expect(failure).toBeInViewport();
    expect(
      await failure.evaluate(
        (node) => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight,
      ),
    ).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await expect(editor).toContainText("Keep my failed draft");
    await expect(
      page.getByRole("tab", { name: /^notes\.md(?: Unsaved changes)?$/ }),
    ).toHaveAttribute("aria-description", /Unsaved changes/);
    await expect(page.getByLabel("Disk writes")).toHaveText("0");
    await page.screenshot({
      path: info.outputPath(`save-error-${light ? "light" : "dark"}-320.png`),
    });
    // The full cause opens from Details and stays readable at this width.
    await page.getByRole("button", { name: /^Details/ }).click();
    await expect(page.getByRole("dialog", { name: /^Details/ })).toContainText(message);
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      (
        window as unknown as { fileSaveFixture: { failWrites: boolean } }
      ).fileSaveFixture.failWrites = false;
    });
    await save.click();
    await expect(failure).toHaveText("Saved");
    await expect(page.getByLabel("Disk writes")).toContainText("1: ");
    await expect(page.getByLabel("Disk writes")).toContainText("Keep my failed draft");
    await expect(editor).toContainText("Keep my failed draft");
    await expect(
      page.getByRole("tab", { name: /^notes\.md(?: Unsaved changes)?$/ }),
    ).not.toHaveAttribute("aria-description", /Unsaved changes/);
  });
}

test("save works from editor, Explorer and preview without taking over chat", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/browser/files/file-save.html");
  const save = page.getByRole("button", { name: "Save", exact: true });
  const source = page.getByRole("tab", { name: "Source", exact: true });
  const preview = page.getByRole("tab", { name: "Preview", exact: true });
  await source.click();
  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("First edit");
  await expect(page.getByRole("tab", { name: /^notes\.md(?: Unsaved changes)?$/ })).toHaveAttribute(
    "aria-description",
    /Unsaved changes/,
  );
  await expect(
    page.getByRole("tab", { name: /^notes\.md(?: Unsaved changes)?$/ }),
  ).toHaveAccessibleName("notes.md Unsaved changes");
  await expect(saveStatus(page)).toContainText("Unsaved changes");
  await page.keyboard.press("Control+s");
  const writes = page.getByLabel("Disk writes");
  await expect(writes).toContainText("1: ");
  await expect(writes).toContainText("First edit");
  await expect(
    page.getByRole("tab", { name: /^notes\.md(?: Unsaved changes)?$/ }),
  ).not.toHaveAttribute("aria-description", /Unsaved changes/);
  await page.keyboard.type(" second");
  await page.locator("button[data-explorer-root]").click();
  await page.keyboard.press("Control+s");
  await expect(writes).toContainText("2: ");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" third");
  await preview.click();
  await expect(page.locator("[data-markdown-view-active]")).toContainText(
    "First edit second third",
  );
  await page.getByRole("textbox", { name: "Chat draft" }).focus();
  await page.keyboard.press("Control+s");
  await expect(writes).toContainText("2: ");
  await save.click();
  await expect(writes).toContainText("3: ");
  await expect(saveStatus(page)).toContainText("Saved");
  await preview.focus();
  await page.keyboard.press("Control+s");
  await expect(writes).toContainText("4: ");

  for (const width of [390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 700 });
    for (const light of [false, true]) {
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        light,
      );
      await expect(save).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 700 });
  await page.screenshot({ path: info.outputPath("save-mobile.png") });
  await page.getByRole("button", { name: "Editor settings", exact: true }).click();
  await page.getByRole("switch", { name: "Autosave", exact: true }).click();
  await page.getByRole("button", { name: "Editor settings", exact: true }).click();
  await source.click();
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" autosaved");
  await expect(writes).toContainText("5: ");
  await expect(writes).toContainText("autosaved");
  await expect(
    page.getByRole("tab", { name: /^notes\.md(?: Unsaved changes)?$/ }),
  ).not.toHaveAttribute("aria-description", /Unsaved changes/);
  expect(errors).toEqual([]);
});
