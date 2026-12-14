import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";

for (const mode of ["file", "inline", "split"]) {
  test(`blame column resizes without changing code in ${mode}`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("bycoda.inlineBlame", "1");
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        configurable: true,
        value: {
          transformCallback: () => 0,
          invoke: async (command: string) =>
            command === "git_blame"
              ? Array.from({ length: 500 }, (_, index) => ({
                  line: index + 1,
                  sha: "a".repeat(40),
                  shortSha: "aaaaaaa",
                  author: "bahadryalcn",
                  timestamp: Math.floor(Date.now() / 1000) - 3600,
                  summary: "Keep blame details and code available",
                }))
              : null,
        },
      });
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/tests/browser/files/editor-selection.html?readability=large&search=${mode}`);
    const editor = page.locator(".cm-editor").last();
    const handle = editor.getByRole("separator", { name: "Blame", exact: true });
    const gutter = editor.locator(".cm-blameGutter");
    await expect(handle).toBeVisible();
    await expect(gutter).toContainText("bahadryalcn");
    const original = await editor.locator(".cm-content").textContent();
    const drag = async (delta: number, cancel = false) => {
      const box = (await handle.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 40);
      await page.mouse.down();
      await page.mouse.move(box.x + delta, box.y + 40, { steps: 5 });
      if (cancel) await page.keyboard.press("Escape");
      await page.mouse.up();
    };
    await expect(handle).toHaveAttribute("aria-valuenow", "120");
    await drag(-30);
    await expect(handle).toHaveAttribute("aria-valuenow", "90");
    expect((await gutter.boundingBox())!.width).toBeCloseTo(90, 0);
    const bounds = (await gutter.boundingBox())!;
    expect((await handle.boundingBox())!.x).toBeCloseTo(bounds.x + bounds.width, 0);
    await drag(64);
    await expect(handle).toHaveAttribute("aria-valuenow", "154");
    await drag(-50, true);
    await expect(handle).toHaveAttribute("aria-valuenow", "154");
    await handle.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(handle).toHaveAttribute("aria-valuenow", "138");
    expect(await editor.locator(".cm-content").textContent()).toBe(original);
    await page.keyboard.press("Enter");
    await expect(handle).toHaveAttribute("aria-valuenow", "120");
    await handle.press("Shift+ArrowRight");
    await expect(handle).toHaveAttribute("aria-valuenow", "184");
    await page.setViewportSize({ width: 420, height: 800 });
    await expect
      .poll(async () => Number(await handle.getAttribute("aria-valuenow")))
      .toBeLessThanOrEqual(168);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(handle).toHaveAttribute("aria-valuenow", "184");
    await handle.press("Enter");
    await handle.press("Shift+ArrowLeft");
    await expect(handle).toHaveAttribute("aria-valuenow", "72");
    // The chosen width is remembered for editors opened later.
    await handle.press("Shift+ArrowRight");
    await expect(handle).toHaveAttribute("aria-valuenow", "136");
    await page.reload();
    await expect(handle).toHaveAttribute("aria-valuenow", "136");
    await editor.locator(".cm-blameCommit").first().hover();
    await expect(page.getByRole("tooltip")).toContainText("Keep blame details and code available");
    await handle.hover();
    const captureDir = "temp/verification/blame-resize";
    mkdirSync(captureDir, { recursive: true });
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 800 });
      for (const light of [false, true]) {
        await page.evaluate(
          (light) => document.documentElement.classList.toggle("theme-light", light),
          light,
        );
        await page.screenshot({
          path: `${captureDir}/${mode}-${width}-${light ? "light" : "dark"}.png`,
        });
      }
    }
    // A long, vertically scrolled document keeps the divider pinned to the viewport.
    await editor.locator(".cm-scroller").evaluate((element) => {
      element.scrollTop = 1200;
    });
    await expect(handle).toBeInViewport();
  });
}

test("editor scrollbar reveals on hover and focus without moving content", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: { invoke: async () => null, transformCallback: () => 0 },
      configurable: true,
    });
  });
  await page.goto("/tests/browser/files/editor-selection.html?readability=large");
  const editor = page.locator(".cm-editor").first();
  const thumb = editor.locator(".cm-editorScrollbarThumb");
  const scroller = editor.locator(".cm-scroller");
  await expect(thumb).toBeVisible();
  await editor.locator(".cm-content").evaluate((element) => (element as HTMLElement).blur());
  await page.mouse.move(1, 1);
  await expect(thumb).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const width = await scroller.evaluate((element) => element.clientWidth);
  await editor.hover();
  await expect(thumb).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.mouse.move(1, 1);
  await editor.locator(".cm-content").focus();
  await expect(thumb).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.keyboard.press("Control+End");
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await scroller.evaluate((element) => element.clientWidth)).toBe(width);
  await page.emulateMedia({ forcedColors: "active" });
  await expect(editor.locator(".cm-editorScrollbar")).toBeHidden();
  await expect(scroller).toHaveCSS("scrollbar-width", "auto");
});

for (const mode of ["file", "inline", "split"]) {
  test(`editor context menu works in ${mode}`, async ({ page, context, browserName }, info) => {
    // WebKit grants clipboard reads; writes still use the actual Copy gesture.
    await context.grantPermissions(
      browserName === "webkit" ? ["clipboard-read"] : ["clipboard-read", "clipboard-write"],
    );
    await page.addInitScript(() => {
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        value: {
          // Formatting runs in the project's formatter on the owning machine: stand in for it.
          invoke: async (command: string, args?: { source?: string }) =>
            command === "format_text_file" && typeof args?.source === "string"
              ? {
                  formatted: args.source.replace(
                    "const value={x:1,y:2}",
                    "const value = { x: 1, y: 2 };",
                  ),
                  cursorOffset: 0,
                }
              : null,
          transformCallback: () => 0,
        },
        configurable: true,
      });
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/tests/browser/files/editor-selection.html?search=${mode}`, {
      waitUntil: "domcontentloaded",
    });
    const editors = page.locator(".cm-editor");
    const content = editors.last().locator(".cm-content");
    await content.click();
    await page.keyboard.press("Control+a");
    await page.keyboard.insertText("const value={x:1,y:2}");
    const editedLine = content.locator(".cm-line").filter({ hasText: "const value={x:1,y:2}" });
    await expect(editedLine).toHaveCount(1);
    const captureDir = `temp/verification/2026-11-03-editor-format/${info.project.name}`;
    mkdirSync(captureDir, { recursive: true });
    for (const light of [false, true]) {
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        light,
      );
      // Inline diffs can place a large, non-editable deleted-chunk widget in
      // the content midpoint. Open actions on the actual modified line.
      await editedLine.click({ button: "right" });
      const menu = page.getByRole("menu", { name: "Editor actions" });
      await expect(menu.getByRole("menuitem", { name: "Format document" })).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: "Save", exact: true })).toBeEnabled();
      await page.screenshot({ path: `${captureDir}/${mode}-${light ? "light" : "dark"}.png` });
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
    }
    await editedLine.click();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Format document" }).click();
    await expect(content).toContainText("const value = { x: 1, y: 2 };");
    await page.keyboard.press("Control+z");
    await expect(content).toContainText("const value={x:1,y:2}");
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Copy", exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("const value={x:1,y:2}");
    if (mode === "split") {
      await editors.first().locator(".cm-content").click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "Paste", exact: true })).toBeDisabled();
      await expect(page.getByRole("menuitem", { name: "Format document" })).toHaveCount(0);
    }
  });
}

for (const mode of ["file", "inline", "split"]) {
  test(`readability preserves drafts and visible structure in ${mode}`, async ({ page }, info) => {
    await page.goto(`/tests/browser/files/editor-selection.html?readability=code&search=${mode}`);
    const editors = page.locator(".cm-editor");
    await expect(editors).toHaveCount(mode === "split" ? 2 : 1);
    for (const editor of await editors.all()) {
      await expect(editor.locator(".cm-commentAnnotation").first()).toContainText("TODO");
      await expect(editor.locator(".cm-indentBand-0").first()).toBeVisible();
      await expect(editor.locator(".cm-rainbowBracket-0").first()).toBeVisible();
      await expect(editor.locator(".cm-content")).not.toHaveCSS("background-image", "none");
      await expect(
        editor.locator('[class*="cm-rainbowBracket-"]').filter({ hasText: "not a bracket" }),
      ).toHaveCount(0);
    }
    const content = editors.last().locator(".cm-content");
    await content.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("// unsaved draft");
    for (const light of [false, true]) {
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        light,
      );
      const band = editors.last().locator(".cm-indentBand-0").first();
      await expect(band).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(content).toContainText("// unsaved draft");
      const alert = editors.last().locator(".cm-readability-error").first();
      const alertText = alert.locator("span").first();
      const expectedColor = await alert.evaluate((element) => {
        const probe = document.createElement("span");
        probe.style.color = "var(--ui-code-error)";
        element.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      });
      await expect((await alertText.count()) ? alertText : alert).toHaveCSS("color", expectedColor);
      await editors
        .last()
        .screenshot({ path: info.outputPath(`${mode}-${light ? "light" : "dark"}.png`) });
    }
  });
}

// Readability marks appear per viewport. If one added width, a deeply indented line would
// wrap differently after CodeMirror measured it and the split review would re-align both
// panes on every scroll.
for (const mode of ["file", "split"]) {
  test(`readability marks leave line heights and wrap points unchanged in ${mode}`, async ({
    page,
  }) => {
    await page.goto(`/tests/browser/files/editor-selection.html?readability=deep&search=${mode}`);
    const editors = page.locator(".cm-editor");
    await expect(editors).toHaveCount(mode === "split" ? 2 : 1);
    await expect(editors.last().locator(".cm-indentBand-3").first()).toBeVisible();
    await expect(editors.last().locator(".cm-commentAnnotation").first()).toBeVisible();
    const geometry = () =>
      page.evaluate(() =>
        [...document.querySelectorAll(".cm-line")].map((line) => {
          // Text rectangles only: a mark's own box may extend its painted background.
          const rows: DOMRect[] = [];
          const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const range = document.createRange();
            range.selectNodeContents(node);
            rows.push(...range.getClientRects());
          }
          return {
            height: line.getBoundingClientRect().height,
            rows: new Set(rows.map((rect) => Math.round(rect.bottom))).size,
            end: Math.round(rows.at(-1)?.right ?? 0),
          };
        }),
      );
    const decorated = await geometry();
    expect(decorated.some((line) => line.rows > 1)).toBe(true);
    await page.addStyleTag({
      content:
        '.cm-indentBand, .cm-commentAnnotation, [class*="cm-rainbowBracket-"], [class*="cm-readability-"] { all: unset !important; }',
    });
    expect(await geometry()).toEqual(decorated);
    if (mode === "split") {
      const widths = await page
        .locator(".cm-lineNumbers")
        .evaluateAll((gutters) => gutters.map((gutter) => gutter.getBoundingClientRect().width));
      expect(widths).toHaveLength(2);
      expect(Math.abs(widths[0] - widths[1])).toBeLessThan(0.1);
    }
  });
}

test("CSS color previews and variable completion work with unsaved declarations", async ({
  page,
}) => {
  await page.goto("/tests/browser/files/editor-selection.html?readability=css");
  const editor = page.locator(".cm-editor");
  await expect(editor.locator(".cm-colorSwatch")).toHaveCount(3);
  await expect(editor.locator('.cm-colorSwatch[title="#aabbcc"]')).toHaveCSS(
    "background-color",
    "rgb(170, 187, 204)",
  );
  const line = editor.locator(".cm-line").filter({ hasText: "color: var(--br)" });
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+Space");
  await expect(editor.getByRole("option").filter({ hasText: "--brand" })).toHaveCount(1);
  await expect(editor.getByRole("option").filter({ hasText: "--brand" })).toBeVisible();
  // This is a deliberate CodeMirror interaction guard, rather than a network
  // or render wait: acceptance/navigation is disabled for 75ms after opening.
  await page.waitForTimeout(100);
  await page.keyboard.press("ArrowDown");
  await expect(editor.getByRole("option").filter({ hasText: "--brand" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.keyboard.press("Enter");
  await expect(editor.locator(".cm-content")).toContainText("var(--brand)");
});

test("embedded CSS excludes HTML examples and matching tags remain interactive", async ({
  page,
}) => {
  await page.goto("/tests/browser/files/editor-selection.html?readability=html");
  const editor = page.locator(".cm-editor");
  await editor.locator(".cm-content").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(editor.locator(".cm-matchingBracket")).toHaveText(["div", "div"]);
  const line = editor.locator(".cm-line").filter({ hasText: "color: var(--re)" });
  await line.click();
  await page.keyboard.press("Home");
  // The caret is between the e and ) in var(--re).
  for (let i = 0; i < 19; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Control+Space");
  await expect(editor.getByRole("option").filter({ hasText: "--real" })).toHaveCount(1);
  await expect(editor.getByRole("option").filter({ hasText: /--fake|--outside/ })).toHaveCount(0);
});

test("split originals stay read-only and edited text supports undo", async ({ page }) => {
  await page.goto("/tests/browser/files/editor-selection.html?readability=code&search=split");
  const editors = page.locator(".cm-editor");
  await expect(editors).toHaveCount(2);
  const original = editors.first().locator(".cm-content");
  const text = await original.textContent();
  await original.click();
  await page.keyboard.type("SHOULD_NOT_CHANGE");
  await expect(original).toHaveText(text!);
  const current = editors.last().locator(".cm-content");
  await current.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("// undo this");
  await expect(current).toContainText("// undo this");
  await page.keyboard.press("Control+z");
  await expect(current).not.toContainText("// undo this");
  await expect(original).toHaveText(text!);
});

test("split review scrolls natively from either pane with wheel, touchpad and diagonal input", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto("/tests/browser/files/editor-selection.html?search=split");
  const scroller = page.locator(".cm-mergeView");
  await expect(page.locator(".cm-mergeView .cm-editor")).toHaveCount(2);
  const gestures: [string, [number, number][]][] = [
    [
      "wheel",
      [
        [0, 100],
        [0, 100],
      ],
    ],
    ["touchpad", Array.from({ length: 10 }, (): [number, number] => [0, 12])],
    ["diagonal", Array.from({ length: 4 }, (): [number, number] => [20, 60])],
  ];
  for (const pane of [".cm-merge-a", ".cm-merge-b"]) {
    for (const [, steps] of gestures) {
      await scroller.evaluate((node) => {
        node.scrollTop = 0;
      });
      const box = (await page.locator(`${pane} .cm-content`).boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 120);
      for (const [dx, dy] of steps) await page.mouse.wheel(dx, dy);
      await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(100);
      // The pane itself never takes the gesture.
      expect(
        await page
          .locator(`${pane} .cm-scroller`)
          .evaluate((node) => node.scrollTop + node.scrollLeft),
      ).toBe(0);
    }
  }
});

test("readability follows long-file scrolling in narrow reduced-motion layouts", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto("/tests/browser/files/editor-selection.html?readability=large");
  const editor = page.locator(".cm-editor");
  await editor.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await expect(editor.locator(".cm-content")).toContainText("block299");
  await expect(editor.locator(".cm-commentAnnotation").last()).toHaveText("TODO:");
  await expect(editor.locator(".cm-indentBand").last()).toBeVisible();
  await expect(editor.locator(".cm-rainbowBracket-1").last()).toBeVisible();
  await page.keyboard.press("Control+Home");
  await expect(editor.locator(".cm-content")).toContainText("block0");
  await expect(editor.locator(".cm-commentAnnotation").first()).toHaveText("TODO:");
});

test("output severity and asynchronous inline errors are visible", async ({ page }) => {
  await page.goto("/tests/browser/files/editor-selection.html?readability=log");
  await expect(page.locator(".cm-logLine-error")).toContainText("ERROR");
  await expect(page.locator(".cm-logLine-warning")).toContainText("WARN");
  await page.goto("/tests/browser/files/editor-selection.html");
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("const broken = ;");
  await expect(page.locator(".cm-diagnosticLabel")).toContainText("error:");
});

test("code themes update open editors without replacing unsaved text", async ({ page }) => {
  await page.goto("/tests/browser/files/editor-selection.html");
  const content = page.locator(".cm-content").last();
  await content.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("// unsaved draft");
  const keyword = content
    .locator("span")
    .filter({ hasText: /^const$/ })
    .first();
  await expect(keyword).toHaveCSS("color", "rgb(255, 123, 114)");
  await page.evaluate(() => {
    document.documentElement.dataset.codeTheme = "dracula";
  });
  await expect(keyword).toHaveCSS("color", "rgb(255, 121, 198)");
  await expect(content).toContainText("// unsaved draft");
  await page.evaluate(() => {
    document.documentElement.classList.add("theme-light");
    document.documentElement.style.setProperty("--appearance-code-size", "16px");
  });
  await expect(keyword).toHaveCSS("color", "rgb(207, 34, 46)");
  await expect(page.locator(".cm-editor").last()).toHaveCSS("font-size", "16px");
  await expect(content).toContainText("// unsaved draft");
});

for (const mode of ["file", "inline", "split"]) {
  test(`find stays readable and visible while scrolling ${mode}`, async ({ page }, info) => {
    await page.goto(`/tests/browser/files/editor-selection.html?search=${mode}`);
    const editor = page.locator(".cm-editor").last();
    await editor.locator(".cm-content").click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("Control+f");
    const find = editor.getByRole("textbox", { name: "Find", exact: true });
    await find.fill("value");
    await expect(editor.locator(".cm-find-count")).toContainText("300");
    await find.press("Control+h");
    const replace = editor.getByRole("textbox", { name: "Replace", exact: true });
    await expect(replace).toBeFocused();
    await expect(editor.getByRole("button", { name: "Replace all", exact: true })).toBeVisible();

    for (const width of [390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 700 });
      for (const light of [false, true]) {
        await page.evaluate(
          (light) => document.documentElement.classList.toggle("theme-light", light),
          light,
        );
        const minimumWidth = mode === "split" && width === 390 ? 60 : 100;
        await expect
          .poll(async () => (await find.boundingBox())?.width ?? 0)
          .toBeGreaterThan(minimumWidth);
        const panel = editor.locator(".cm-find");
        const bounds = await panel.boundingBox();
        expect(bounds!.width).toBeLessThanOrEqual(520);
        await expect(panel.getByRole("button", { name: "Toggle replace" })).toBeInViewport();
        for (const control of await panel.locator("input, button, .cm-find-count").all()) {
          if (!(await control.isVisible())) continue;
          const box = (await control.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(bounds!.x);
          expect(box.x + box.width).toBeLessThanOrEqual(bounds!.x + bounds!.width + 1);
        }
      }
    }

    await page.setViewportSize({ width: mode === "split" ? 768 : 390, height: 700 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const scroller =
      mode === "split" ? page.locator(".cm-mergeView") : editor.locator(".cm-scroller");
    await scroller.evaluate((node) => {
      node.scrollTop = 1500;
    });
    await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(1000);
    await expect
      .poll(async () => {
        const panel = (await editor.locator(".cm-find").boundingBox())!;
        const area = (await (mode === "split" ? scroller : editor).boundingBox())!;
        return panel.y >= area.y - 1 && panel.y + panel.height <= area.y + area.height;
      })
      .toBe(true);
    await expect(find).toBeInViewport();
    await page.screenshot({ path: info.outputPath(`find-${mode}.png`) });
    await find.press("Enter");
    await expect(editor.locator(".cm-find-count")).toContainText("2 of 300");
    await editor.getByRole("button", { name: "Toggle replace" }).click();
    await expect(replace).toBeHidden();
    await editor.getByRole("button", { name: "Toggle replace" }).press("Enter");
    await expect(editor.getByRole("textbox", { name: "Replace", exact: true })).toBeVisible();
    await find.press("Escape");
    await expect(find).toHaveCount(0);
  });
}

test("Ctrl+H opens replacement directly and both replacement actions edit the document", async ({
  page,
}) => {
  await page.goto("/tests/browser/files/editor-selection.html?search=file");
  const editor = page.locator(".cm-editor");
  await editor.locator(".cm-content").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Control+h");
  const find = editor.getByRole("textbox", { name: "Find", exact: true });
  const replace = editor.getByRole("textbox", { name: "Replace", exact: true });
  await expect(replace).toBeFocused();
  await find.fill("value");
  await replace.fill("item");
  await editor.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(editor.locator(".cm-find-count")).toContainText("299");
  await editor.getByRole("button", { name: "Replace all", exact: true }).click();
  await expect(editor.locator(".cm-find-count")).toHaveText("No results");
  await replace.press("Escape");
  await page.keyboard.press("Control+Home");
  await expect(editor.locator(".cm-content")).toContainText("const item0");
});

test("selected code has a clickable chat action, shortcut and dismiss behavior", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/browser/files/editor-selection.html", { waitUntil: "domcontentloaded" });
  const editor = page.locator(".cm-content");
  const toolbar = page.getByRole("toolbar", { name: "Selected code actions" });
  await editor.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(toolbar).toBeVisible();
  await expect(editor).toBeFocused();
  // The shortcut renders as separate key caps.
  await expect(toolbar.locator("kbd")).toHaveText(["Ctrl", "L"]);
  // The action and shortcut remain on one row, as in the editor reference.
  await expect(toolbar.getByRole("button")).toHaveCSS("white-space", "nowrap");
  await page.screenshot({ path: info.outputPath("selected-code-chat-action.png") });
  await toolbar.getByRole("button").click();
  await expect(page.getByRole("textbox", { name: "Chat draft" })).toHaveValue(
    /\[value\.ts L1-2\]\(bycoda-citation:/,
  );
  await expect(toolbar).toHaveCount(0);
  await editor.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(toolbar).toBeVisible();
  await page.keyboard.press("Control+l");
  await expect(page.getByRole("textbox", { name: "Chat draft" })).toHaveValue(
    /\[value\.ts L1-2\]\(bycoda-citation:[\s\S]*\[value\.ts L1\]\(bycoda-citation:/,
  );
  await expect(toolbar).toHaveCount(0);
  await page.keyboard.press("Shift+ArrowDown");
  await expect(toolbar).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(toolbar).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a diff line comment opens inside the code, takes focus and adds to chat", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // The plain sample with one changed line ("loading state" was "pending state").
  await page.goto("/tests/browser/files/editor-selection.html?search=inline&readability=plain", {
    waitUntil: "domcontentloaded",
  });
  const open = async () => {
    await page.locator(".cm-gitInsertedLine").first().hover();
    await page.locator(".cm-gitHunkBtn[aria-label='Comment on line']").click();
  };
  await open();
  const row = page.locator(".cm-content .cm-diffCommentBox");
  await expect(row).toBeVisible();
  // The row sits in the code flow, between lines, not in a floating dialog.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const field = row.getByRole("textbox", { name: "Comment", exact: true });
  await expect(field).toBeFocused();
  await field.pressSequentially("Check the boundary");
  await expect(field).toHaveValue("Check the boundary");
  await page.screenshot({ path: info.outputPath("diff-comment-row.png") });
  await field.press("Escape");
  await expect(row).toHaveCount(0);

  await open();
  await expect(field).toBeFocused();
  await field.fill("Keep this");
  await field.press("Control+Enter");
  await expect(row).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Chat draft" })).toHaveValue(
    /bycoda-citation:.*Keep%20this/,
  );
  expect(errors).toEqual([]);
});

test("a regular file line comment opens inside the code and adds to chat", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/browser/files/editor-selection.html?search=file", {
    waitUntil: "domcontentloaded",
  });
  await page.locator(".cm-line").nth(1).hover();
  const trigger = page.locator(".cm-gitHunkBtn[aria-label='Comment on line']");
  await expect(trigger).toBeVisible();
  await trigger.click();
  const row = page.locator(".cm-content .cm-diffCommentBox");
  await expect(row).toBeVisible();
  const field = row.getByRole("textbox", { name: "Comment", exact: true });
  await expect(field).toBeFocused();
  await field.fill("Regular file note");
  await field.press("Control+Enter");
  await expect(row).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Chat draft" })).toHaveValue(
    /\[value\.ts L2\]\(bycoda-citation:.*Regular%20file%20note/,
  );
  expect(errors).toEqual([]);
});

for (const mode of ["file", "inline", "split"]) {
  test(`Ctrl+wheel zooms the visible code in ${mode} editors`, async ({ page }) => {
    await page.goto(`/tests/browser/files/editor-selection.html?search=${mode}`);
    const editors = page.locator(".cm-editor");
    const content = editors.last().locator(".cm-content");
    await expect(content).toBeVisible();
    const sizes = () =>
      page.evaluate(() =>
        [...document.querySelectorAll(".cm-editor .cm-content, .cm-editor .cm-gutters")].map(
          (node) => getComputedStyle(node).fontSize,
        ),
      );
    expect(new Set(await sizes())).toEqual(new Set(["13px"]));
    const box = (await content.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 40);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -100);
    await page.mouse.wheel(0, -100);
    await page.keyboard.up("Control");
    await expect.poll(async () => new Set(await sizes())).toEqual(new Set(["15px"]));
    expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
  });
}

test("split search keeps independent compact toolbars and keyboard focus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/tests/browser/files/editor-selection.html?search=split", {
    waitUntil: "domcontentloaded",
  });
  const editors = page.locator(".cm-editor");
  await expect(editors).toHaveCount(2);
  const left = editors.first();
  const right = editors.last();
  const leftFind = left.getByRole("textbox", { name: "Find", exact: true });
  const rightFind = right.getByRole("textbox", { name: "Find", exact: true });

  await left.locator(".cm-content").click();
  await page.keyboard.press("Control+f");
  await expect(leftFind).toBeFocused();
  await leftFind.fill("value10");
  await left.getByRole("button", { name: "Match whole word", exact: true }).click();
  await expect(left.locator(".cm-find-count")).toContainText("1 of 1");
  await right.locator(".cm-content").click();
  await page.keyboard.press("Control+f");
  await expect(rightFind).toBeFocused();
  await rightFind.fill("value2");
  await expect(right.locator(".cm-find-count")).toContainText("111");
  await expect(leftFind).toHaveValue("value10");
  await expect(left.getByRole("button", { name: "Match whole word", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    right.getByRole("button", { name: "Match whole word", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  await rightFind.press("Control+f");
  await expect(rightFind).toBeFocused();
  for (const editor of [left, right]) {
    await expect(editor.locator(".cm-panels-top .cm-find")).toBeVisible();
    await expect(editor.locator(".cm-panels-bottom")).toHaveCount(0);
  }

  mkdirSync("temp/verification/split-search", { recursive: true });
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 800 });
    for (const light of [false, true]) {
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        light,
      );
      for (const editor of [left, right]) {
        const panel = editor.locator(".cm-find");
        const bounds = (await panel.boundingBox())!;
        for (const control of await panel.locator("input, button, .cm-find-count").all()) {
          if (!(await control.isVisible())) continue;
          const box = (await control.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(bounds.x - 1);
          expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
        }
      }
      await page.screenshot({
        path: `temp/verification/split-search/${light ? "light" : "dark"}-${width}.png`,
      });
    }
  }
  await rightFind.press("Escape");
  await expect(rightFind).toHaveCount(0);
  await expect(leftFind).toBeVisible();
  await leftFind.focus();
  await leftFind.press("Control+f");
  await expect(leftFind).toBeFocused();
  await expect(left.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
  const originalDocument = () =>
    page.evaluate(() =>
      (window as Window & { __editorDocument(index: number): string }).__editorDocument(0),
    );
  const original = await originalDocument();
  await left.locator(".cm-content").focus();
  await page.keyboard.type("unexpected edit");
  expect(await originalDocument()).toBe(original);
});

test("plan editor field preserves geometry and draft", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto("/tests/browser/files/editor-selection.html?plan");
  await page.getByRole("button", { name: "Source", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Plan markdown", exact: true });
  await expect(editor).toBeVisible();
  const metrics = await editor.evaluate((node) => {
    const e = node as HTMLTextAreaElement;
    const cs = getComputedStyle(e);
    const field = e.closest("[data-fill]") ?? e.parentElement?.parentElement?.parentElement;
    return {
      min: cs.minHeight,
      max: cs.maxHeight,
      line: cs.lineHeight,
      padding: cs.padding,
      height: e.getBoundingClientRect().height,
      fieldHeight: field?.getBoundingClientRect().height,
      scrollHeight: e.scrollHeight,
      clientHeight: e.clientHeight,
    };
  });
  console.log("PLAN_GEOMETRY", JSON.stringify(metrics));
  await editor.fill(Array.from({ length: 100 }, (_, i) => `Changed line ${i}`).join("\n"));
  await expect(editor).toHaveValue(/Changed line 99/);
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
});
