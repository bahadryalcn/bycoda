import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { themeByWidth } from "../support/uiLayoutAssertions";

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`locks Word on open and after save at ${width}px in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/tests/browser/chat/generated-file-links.html?theme=${theme}&docx`);
    const preview = page.locator('[contenteditable="false"]');
    await expect(preview).toContainText("Word preview");
    const unlock = page.getByRole("button", { name: "Unlock Word" });
    const save = page.getByRole("button", { name: "Save", exact: true });
    await expect(unlock).toBeVisible();
    await expect(save).toHaveCount(0);
    const directory = resolve("temp/verification/udf-and-file-links");
    await mkdir(directory, { recursive: true });
    await page.screenshot({ path: resolve(directory, `word-locked-${theme}-${width}.png`) });
    await unlock.click();
    const editor = page.getByRole("textbox", { name: "Document preview" });
    await editor.fill("Word draft");
    await page.getByRole("button", { name: "Lock Word" }).click();
    await expect(preview).toContainText("Word draft");
    await expect(save).toHaveCount(0);
    await unlock.click();
    await expect(editor).toContainText("Word draft");
    await save.click();
    await expect(preview).toContainText("Word draft");
    await expect(unlock).toBeVisible();
    await expect(save).toHaveCount(0);
  });

  test(`shows five remote conversation images at ${width}px in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme as "light" | "dark" });
    await page.goto(`/tests/browser/chat/generated-file-links.html?theme=${theme}&remoteImages`);
    const gallery = page.locator("[data-media-gallery]");
    await expect(gallery).toHaveCount(1);
    const frames = page.locator("[data-local-media]");
    await expect(frames).toHaveCount(5);
    for (const frame of await frames.all()) {
      await frame.scrollIntoViewIfNeeded();
      await expect(frame.locator("img")).toHaveJSProperty("naturalWidth", 480);
    }
    await expect(gallery).toContainText("Mavi kıvrımlar");
    await expect(gallery).toContainText("Açık mavi katmanlar");
    const firstBox = await frames.nth(0).boundingBox();
    const secondBox = await frames.nth(1).boundingBox();
    expect(firstBox && secondBox && Math.abs(firstBox.y - secondBox.y) < 4).toBe(true);
    await frames.first().scrollIntoViewIfNeeded();
    await expect(frames.first().locator("img")).toHaveJSProperty("naturalWidth", 480);
    const directory = resolve("temp/verification/remote-chat-images");
    await mkdir(directory, { recursive: true });
    await page.screenshot({
      path: resolve(directory, `inline-${theme}-${width}.png`),
      fullPage: true,
    });
    await page.getByRole("button", { name: "Mavi kıvrımlar", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("img")).toBeVisible();
    await expect(dialog).toContainText("1 of 5");
    await page.keyboard.press("ArrowRight");
    await expect(dialog).toContainText("2 of 5");
    await expect(dialog.getByRole("img")).toBeVisible();
    await page.screenshot({ path: resolve(directory, `viewer-${theme}-${width}.png`) });
  });

  test(`generated HTML, PDF and Word links retain message folder at ${width}px in ${theme}`, async ({
    page,
  }) => {
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "platform", { value: "Win32" }),
    );
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme as "light" | "dark" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`/tests/browser/chat/generated-file-links.html?theme=${theme}`);
    for (const filename of ["missing.pdf", "missing.docx", "missing.zip"]) {
      const link = page.getByRole("link", { name: filename, exact: true });
      await expect(link.locator(".file-ref-label")).toHaveCSS(
        "text-decoration-line",
        "line-through",
      );
    }
    const indexed = page.getByRole("link", { name: "indexed.ts", exact: true });
    await expect(indexed.locator(".file-ref-label")).toHaveCSS("text-decoration-line", "none");
    for (const [index, extension] of ["html", "pdf", "docx"].entries()) {
      const filename = `Acme-Observer-Yatirimci-Sunumu.${extension}`;
      const link = page.getByRole("link", { name: filename, exact: true });
      await expect(link).toBeVisible();
      await expect(link.locator(".file-ref-label")).toHaveCSS("text-decoration-line", "none");
      await link.click();
      await expect(page.getByTestId("open-count")).toHaveText(String(index * 2 + 1));
      await expect(page.getByTestId("opened-path")).toHaveText(
        `G:/Projects/Acme/UI DEVELOPMENTS/ui-tests/investor-deck/${filename}`,
      );
      await expect(page.getByTestId("viewer-kind")).toHaveText(`Viewer: ${extension}`);
      await link.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("open-count")).toHaveText(String(index * 2 + 2));
      await expect(link).toBeFocused();
    }
    const command = page.getByRole("listitem").filter({ hasText: "pnpm test --" });
    const files = command.getByRole("link");
    await expect(files).toHaveCount(6);
    for (const [index, file] of (await files.all()).entries()) {
      const path = await file.innerText();
      await file.click();
      await expect(page.getByTestId("open-count")).toHaveText(String(index + 7));
      await expect(page.getByTestId("opened-path")).toHaveText(
        `G:/Projects/Acme/UI DEVELOPMENTS/ui-tests/${path}`,
      );
    }
    expect(errors).toEqual([]);
    const directory = resolve("temp/verification/chat-missing-file-types");
    await mkdir(directory, { recursive: true });
    await page.screenshot({
      path: resolve(directory, `generated-file-links-${theme}-${width}.png`),
      fullPage: true,
    });
  });

  test(`opens inline .udf file link in side-pane UDF editor with right-click menu at ${width}px in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme as "light" | "dark" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`/tests/browser/chat/generated-file-links.html?theme=${theme}&udf`);

    const udfLink = page.getByRole("link", {
      name: "A25-Y3 Ek Bilirkişi Raporuna İtiraz v5 07.12.26.udf",
      exact: true,
    });
    await expect(udfLink).toBeVisible();
    await udfLink.click();

    const editor = page.locator('[contenteditable="true"]');
    const preview = page
      .locator('[contenteditable="false"]')
      .filter({ hasText: "GAZİANTEP 7. İŞ MAHKEMESİNE" });
    await expect(preview).toContainText("Hücre 1: Hesaplama Özeti");
    await expect(editor).toHaveCount(0);
    const unlock = page.getByRole("button", { name: "Unlock UDF" });
    await expect(unlock).toBeVisible();
    const save = page.getByRole("button", { name: "Save", exact: true });
    await expect(save).toHaveCount(0);
    const directory = resolve("temp/verification/udf-and-file-links");
    await mkdir(directory, { recursive: true });
    await page.screenshot({ path: resolve(directory, `udf-locked-${theme}-${width}.png`) });
    await unlock.click();
    await expect(editor).toBeVisible();
    const sigIcon = page.locator('[data-udf-signature="signed"]');
    await expect(sigIcon).toBeVisible();
    await sigIcon.hover();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText("Electronically signed UDF");
    await expect(tooltip).toContainText("Saving edits will remove the signature.");

    await page.screenshot({
      path: resolve(directory, `udf-editor-${theme}-${width}.png`),
    });
    await editor.click();
    await page.keyboard.insertText("Draft text");
    await page.getByRole("button", { name: "Lock UDF" }).click();
    await expect(editor).toHaveCount(0);
    await expect(save).toHaveCount(0);
    await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
    await page.keyboard.press("Control+s");
    await expect(sigIcon).toBeVisible();
    await unlock.click();
    await expect(editor).toContainText("Draft text");
    await save.click();
    await expect(page.locator('[data-udf-signature="unsigned"]')).toBeVisible();
    await expect(unlock).toBeVisible();
    await expect(editor).toHaveCount(0);

    // Right-click opens file actions menu (Reveal / Open in default app / Copy path).
    await udfLink.click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(menu).toContainText("Open in default app");
    await expect(menu).toContainText("Copy path");
    await page.screenshot({
      path: resolve(directory, `udf-context-menu-${theme}-${width}.png`),
    });

    expect(errors).toEqual([]);
  });
}
